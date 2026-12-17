#!/usr/bin/env node
/**
 * 开发期编排：源码一变就重新构建并重启桌宠应用，替代「npm run watch + 手动退出托盘再启动」。
 *
 * 只给 `npm run dev:app` 用；正式启动仍是 `npm run start:app`，两边定位 Electron 与清理环境变量的口径一致。
 * 构建走一次性 `npm run bundle` 而不是 tsdown --watch：只有子进程退出才算产物写完，否则重启可能读到半个文件。
 * 必须始终成立：构建与重启串行执行，新进程只在旧进程退出后才拉起——端口固定且带单实例锁，抢跑就起不来。
 * @module dsh-pet/scripts/dev-app
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 包根目录 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** 需要监视的源码目录：lib 与 assets 都由这两处派生，不必重复监视 */
const WATCH_DIRS = [join(ROOT, 'src'), join(ROOT, 'runtime', 'electron-helper')];
/** 连续保存的合并窗口（ms）：编辑器一次保存会连发多个事件 */
const DEBOUNCE_MS = 400;
/** 旧进程退出后留给 Chromium 释放 profile 锁与监听端口的余量（ms） */
const RESTART_SETTLE_MS = 500;
/** 新进程启动即退出（多半撞上单实例锁）时的重试次数 */
const LAUNCH_ATTEMPTS = 3;
/** 应用运行状态文件：既有实例与端口都从这里取，不复制源码里的端口常量 */
const RUNTIME_STATE = join(homedir(), '.blue-fish', 'standalone-runtime.json');
/** Electron 可执行文件在解压目录内的相对路径（按平台） */
const ELECTRON_REL =
  process.platform === 'win32'
    ? 'electron.exe'
    : process.platform === 'darwin'
      ? join('Electron.app', 'Contents', 'MacOS', 'Electron')
      : 'electron';

/** 统一前缀：一行构建日志、一行应用日志，靠前缀区分来源 */
const log = (message) => console.log(`[dev] ${message}`);

/** 等待若干毫秒。 */
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * 定位本机已解压的 Electron，口径与 start-app.mjs 一致。
 *
 * @returns 可执行文件绝对路径；找不到时直接退出进程。
 */
function resolveElectron() {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.blue-fish');
  const found = [process.env.BLUE_FISH_ELECTRON_PATH, join(dshHome, 'electron', ELECTRON_REL)].find(
    (value) => value && existsSync(value),
  );
  if (!found) {
    log('找不到 Electron：先跑 `npm run ensure:electron` 或设置 BLUE_FISH_ELECTRON_PATH');
    process.exit(1);
  }
  return found;
}

const electronExe = resolveElectron();

/**
 * 编辑器临时文件、测试文件与生成物不触发重建。
 *
 * @param rel - 相对包根、以 `/` 分隔的路径。
 * @returns 需要忽略时为 true。
 */
function isIgnored(rel) {
  if (/\.test\.[cm]?[jt]s$/.test(rel)) return true;
  // build:desktop-core 每轮都会重写它：监视它会自触发「变化 → 再构建」的死循环。
  if (rel === 'runtime/electron-helper/shared-core.js') return true;
  const base = rel.slice(rel.lastIndexOf('/') + 1);
  return base.startsWith('.') || base.endsWith('~') || base.endsWith('.tmp');
}

/**
 * 判断一次改动需要哪一档更新。
 *
 * @param rel - 相对包根、以 `/` 分隔的路径。
 * @returns `restart` 需要重启进程；`refresh` 只要产物重建后刷新页面。
 */
function classify(rel) {
  // OBS 页面是唯一只进 lib/obs-page.js 的入口：源文件不被 app.js 引用，刷 OBS 源就够。
  // 设置页与对话面板看似同类，但 settings-page / client-chat 同时被 console-page 引用、最终进 app.js，
  // 判成 refresh 会留下「页面已新、进程里那份回落副本还旧」的错位，所以一律按重启处理。
  if (rel.startsWith('src/obs/')) return 'refresh';
  return 'restart';
}

/**
 * 跑一条 npm script 并等它退出。
 *
 * @param name - scripts 里的名字（bundle / build:desktop-core）。
 * @returns 退出码为 0 时为 true。
 */
function runNpmScript(name) {
  return new Promise((resolvePromise) => {
    log(`构建：npm run ${name}`);
    // Windows 上 npm 是 npm.cmd，spawn 不能直接执行 .cmd，统一交给 shell（命令固定、无用户输入）
    const child = spawn(`npm run ${name}`, { cwd: ROOT, stdio: 'inherit', shell: true });
    child.on('error', (error) => {
      log(`无法执行 npm run ${name}：${error.message}`);
      resolvePromise(false);
    });
    child.on('exit', (code) => resolvePromise(code === 0));
  });
}

/** 当前拉起的 Electron 子进程；undefined 表示没有在跑。 */
let electron;
/** 主动结束进程时置位：把「我们让它退」与「它自己崩」分开，避免刷出误导性的日志。 */
let expectedExit = false;

/** 拉起桌宠应用：参数与环境变量与 start-app.mjs 一致。 */
function spawnElectron() {
  const env = { ...process.env };
  // 带着它会以纯 Node 模式启动，应用入口 require('electron') 直接失败
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronExe, [join(ROOT, 'lib', 'app.js')], { cwd: ROOT, env, stdio: 'inherit' });
  child.on('exit', (code, signal) => {
    if (electron === child) electron = undefined;
    if (expectedExit) return;
    log(`Electron 已退出（code=${code}, signal=${signal}）：改代码会重新拉起，Ctrl+C 结束监视`);
  });
  electron = child;
  return child;
}

/**
 * 结束当前 Electron 并等它真的退出。
 *
 * Windows 上 kill() 是 TerminateProcess，主进程退出后渲染进程随之收尾；
 * 2s 还不退说明卡住了，再对整棵进程树强杀——端口没释放，新进程会直接失败。
 */
async function stopElectron() {
  const child = electron;
  if (!child || child.exitCode !== null) return;
  expectedExit = true;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill();
  const hardKill = setTimeout(() => {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    }
  }, 2000);
  // 兜底上限：taskkill 也失败时不能让重启链永久卡住
  await Promise.race([exited, delay(10000)]);
  clearTimeout(hardKill);
  expectedExit = false;
  // 退出事件只说明主进程没了：Chromium 的 profile 锁与 3080 监听还要一拍才放开，
  // 立刻拉起会撞 "Lock file can not be created! Error code: 32"（实测），所以交还调用方前留一段余量。
  await delay(RESTART_SETTLE_MS);
}

/** 拉起新进程并确认它活着；旧实例没退干净时新进程会被单实例锁立刻踢掉，隔一拍重试。 */
async function launch() {
  for (let attempt = 1; attempt <= LAUNCH_ATTEMPTS; attempt += 1) {
    const child = spawnElectron();
    expectedExit = true;
    const outcome = await Promise.race([
      new Promise((done) => child.once('exit', () => done('exited'))),
      delay(1500).then(() => 'alive'),
    ]);
    if (outcome === 'alive') {
      expectedExit = false;
      return;
    }
    log(`新进程启动即退出（第 ${attempt}/${LAUNCH_ATTEMPTS} 次，多半是旧实例还占着单实例锁）`);
    if (attempt < LAUNCH_ATTEMPTS) await delay(800);
  }
  log('多次启动都立即退出：可能还有一个提权运行的旧实例，请从托盘退出（或用管理员权限结束它）');
}

/**
 * 已有实例在跑时直接失败：新进程会被单实例锁踢掉，表现成「改了代码没反应」。
 * 状态文件可能过期，所以只认 /health 真的应答。
 */
async function assertNoRunningInstance() {
  let port;
  try {
    port = JSON.parse(readFileSync(RUNTIME_STATE, 'utf8')).port;
  } catch {
    return;
  }
  if (!port) return;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return;
  } catch {
    return;
  }
  log(`端口 ${port} 上已有桌宠在运行：请先从托盘退出，再跑 npm run dev:app`);
  process.exit(1);
}

/** 同一时刻只跑一条构建/重启链；期间到来的改动并进下一轮，不叠进程。 */
let busy = false;
let queuedChanges = [];

/**
 * 处理一批改动：先构建，再按档决定重启还是只提示刷新。
 *
 * @param files - 本轮合并到的相对路径。
 */
async function handleBatch(files) {
  const preview = files.slice(0, 5).join(', ');
  log(`检测到改动：${files.length > 5 ? `${preview} 等 ${files.length} 个文件` : preview}`);
  if (!(await runNpmScript('bundle'))) {
    log('构建失败：保持当前进程不动，修好后会再自动构建');
    return;
  }
  if (!(await runNpmScript('build:desktop-core'))) {
    log('桌面共享层构建失败：保持当前进程不动，修好后会再自动构建');
    return;
  }
  if (!files.some((file) => classify(file) === 'restart')) {
    log('只有页面级产物变化：刷新设置页 / OBS 源即可，不重启应用');
    return;
  }
  log('重启应用…');
  await stopElectron();
  await launch();
}

/** 把一批改动排进串行队列；正在构建时只登记，等当前轮结束再跑。 */
async function runQueue(files) {
  queuedChanges.push(...files);
  if (busy) return;
  busy = true;
  try {
    while (queuedChanges.length) {
      const batch = queuedChanges;
      queuedChanges = [];
      await handleBatch(batch);
    }
  } finally {
    busy = false;
  }
}

/** 防抖后的待处理集合：一次保存的多个事件合并成一轮。 */
const pending = new Set();
let debounceTimer;

function onFileChanged(rel) {
  pending.add(rel);
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    const files = [...pending];
    pending.clear();
    void runQueue(files);
  }, DEBOUNCE_MS);
}

/** 已建立的目录监视：收尾时逐个关闭。 */
const watchers = [];

/** 递归监视源码目录；该目录不存在时跳过（例如只改了 runtime 的场景）。 */
function startWatching() {
  for (const dir of WATCH_DIRS) {
    if (!existsSync(dir)) continue;
    const watcher = watch(dir, { recursive: true }, (_event, name) => {
      if (!name) return;
      const rel = relative(ROOT, join(dir, name)).split(sep).join('/');
      if (isIgnored(rel)) return;
      onFileChanged(rel);
    });
    watcher.on('error', (error) => log(`监视 ${dir} 中断：${error.message}`));
    watchers.push(watcher);
  }
}

let shuttingDown = false;

/** Ctrl+C / 终止信号：先停子进程再退出，不留没人管的后台窗口。 */
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const watcher of watchers) watcher.close();
  clearTimeout(debounceTimer);
  await stopElectron();
  process.exit(0);
}

async function main() {
  await assertNoRunningInstance();
  log('首次构建…');
  if (!(await runNpmScript('bundle'))) process.exit(1);
  if (!(await runNpmScript('build:desktop-core'))) process.exit(1);
  await launch();
  startWatching();
  log('监视中：改 src/ 或 runtime/electron-helper/ 会自动构建并重启，Ctrl+C 结束');
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
void main();
