'use strict';
/**
 * 系统托盘：桌面显示开关、「窗口模式」与「退出」，呈现层是自绘弹窗。
 *
 * 托盘是桌面模式唯一不进浏览器的入口——某只宠物改成 web/none 后窗口与右键菜单一起消失，
 * 只有托盘还能把它切回来。原生菜单放不下 switch，所以这里只产出快照与动作，UI 交给 tray-menu.js。
 * 写回会触发宿主重启 helper（应用模式是同进程重建），弹窗状态每次打开都从配置重读。
 * @module dsh-pet/runtime/electron-helper/main/tray
 */

const path = require('node:path');
const { createTrayMenu } = require('./tray-menu.js');

/**
 * 造托盘能力。
 *
 * @param deps.app - Electron app（退出）。
 * @param deps.Tray - Electron Tray 构造器。
 * @param deps.nativeImage - Electron nativeImage（图标）。
 * @param deps.BrowserWindow - Electron BrowserWindow（自绘弹窗）。
 * @param deps.ipcMain - Electron ipcMain（弹窗动作频道）。
 * @param deps.screen - Electron screen（弹窗定位）。
 * @param deps.dpi - DPI 能力（forcedScale / primaryScale，弹窗缩放）。
 * @param deps.hostRequest - 与宿主通信（读配置、改 display、请求退出）。
 * @param deps.callbackUrl - bridge 回调地址（建托盘前要等它就绪）。
 * @param deps.isBridge - 是否由宿主以 bridge 模式拉起。
 * @param deps.appMode - 是否同进程应用模式。
 * @param deps.petRoute - 宠物路由前缀。
 * @param deps.platform - 托盘平台差异（tray-platform.js 的判定结果）。
 * @param deps.helperDir - runtime/electron-helper 的绝对目录（图标与弹窗页面在包内）。
 */
function createTray({
  app,
  Tray,
  nativeImage,
  BrowserWindow,
  ipcMain,
  screen,
  dpi,
  hostRequest,
  callbackUrl,
  isBridge,
  appMode,
  petRoute,
  platform,
  helperDir,
}) {
  const isDesktopDisplay = (display) => display === 'desktop' || display === 'both';

  /**
   * 翻转「显示」：勾着的（desktop / both）取消 → `none`；其余（none，以及历史配置里的 `web`）
   * → `desktop`。浏览器半侧已移除，所以不再有「只留浏览器」这一档——写回 `web` 只会让宠物
   * 从桌面消失，看着像坏了。
   */
  const toggleDisplay = (display) => (isDesktopDisplay(display) ? 'none' : 'desktop');

  let tray = null;
  let menu = null;

  /** 写回统一收口：宿主可能因为这次写盘重启本进程，响应不回也要把失败告诉弹窗 */
  async function post(route, body) {
    try {
      await hostRequest('POST', petRoute + route, body === undefined ? undefined : JSON.stringify(body));
      return { ok: true };
    } catch (e) {
      const message = String(e && e.message ? e.message : e);
      console.error('[blue-fish-desktop-helper] tray ' + route + ' failed:', message);
      return { ok: false, error: message };
    }
  }

  function setPetDisplay(id, display) {
    return post('/pet-display', { id, display });
  }

  function setObsCapture(enabled) {
    return post('/obs-capture', { enabled });
  }

  /** 从最新配置里找宠物再翻转，避免弹窗里的快照落后于别的入口改过的值 */
  async function togglePet(id) {
    const snapshot = await buildSnapshot();
    const pet = snapshot && snapshot.pets.find((item) => item.id === String(id || ''));
    if (!pet) return { ok: false, error: 'unknown-pet' };
    return setPetDisplay(pet.id, toggleDisplay(pet.display));
  }

  async function toggleObs() {
    const snapshot = await buildSnapshot();
    if (!snapshot) return { ok: false, error: 'no-tray' };
    return setObsCapture(!snapshot.obsCapture);
  }

  /** 托盘图标：包内 logo 缩到 16×16（macOS 要模板图，否则深色菜单栏下看不见） */
  function trayIcon() {
    const file = path.join(helperDir, '..', '..', 'assets', 'logo.png');
    let img = nativeImage.createFromPath(file);
    if (img.isEmpty()) {
      // 读不到图标 = 托盘不可见但动作逻辑照跑，最难查的一种坏法：必须留下能定位的日志
      console.error('[blue-fish-desktop-helper] tray icon missing or unreadable: ' + file);
      return img;
    }
    img = img.resize({ width: 16, height: 16 });
    if (platform.templateImage) img.setTemplateImage(true);
    return img;
  }

  /**
   * 托盘「退出」是否该出现。
   *
   * 独立应用与手动 start-desktop 流可以自己 app.quit()；isBridge 下本进程由宿主拉起，
   * 自己退会被当成崩溃按退避重启，必须先问宿主（GET /quit 的 canQuit）。
   * @returns 可以自己退出时为 true；探测失败按不支持处理，按钮因此不出现。
   */
  async function canQuitSelf() {
    if (appMode || !isBridge) return true;
    try {
      return JSON.parse((await hostRequest('GET', petRoute + '/quit')).body || '{}').canQuit === true;
    } catch (e) {
      console.error('[blue-fish-desktop-helper] quit capability probe failed:', String(e && e.message ? e.message : e));
      return false;
    }
  }

  /**
   * 按当前配置拼弹窗快照；返回 null 表示此时不该有托盘（开关关掉 / 配置里没有宠物）。
   *
   * on 只反映配置的桌面位，弹窗里的 pending 是渲染层自己的瞬时状态，不在这里留痕。
   */
  async function buildSnapshot() {
    const resp = await hostRequest('GET', petRoute + '/config');
    const merged = JSON.parse(resp.body || '{}');
    // 托盘开关（main 条目的 trayEnabled）：只有显式 false 才不建，缺失或写坏时保持建，
    // 免得一份老配置或一个错值让托盘无声消失。与下面的 pets 取自同一份成品配置。
    if (merged && merged.main && merged.main.trayEnabled === false) return null;
    // 成品聚合的形状是 { <条目>: <整份配置文档> }：顶层键不是宠物，宠物在各条目的 pets 数组里
    // （与渲染端同一契约）。托盘只要 id/name/display，所以不吹条目级字段。
    const pets = Object.values(merged)
      .flatMap((conf) => (conf && Array.isArray(conf.pets) ? conf.pets : []))
      .map((pet) => ({
        id: String((pet && pet.id) || ''),
        name: String((pet && pet.name) || '').trim(),
        display: String((pet && pet.display) || ''),
      }))
      .filter((pet) => pet.id);
    if (!pets.length) return null; // 配置里没有任何宠物：没有可切换的对象，不建托盘
    const canQuit = await canQuitSelf();
    const obsCapture = !!(merged && merged.main && merged.main.obsCaptureEnabled !== false);
    return {
      pets: pets.map((pet) => Object.assign({}, pet, { on: isDesktopDisplay(pet.display) })),
      obsCapture,
      canQuit,
    };
  }

  function quitApp() {
    if (!isBridge || appMode) {
      app.quit();
      return;
    }
    // 交给宿主停机：它会先停本进程再退，所以这条请求不用等结果
    hostRequest('POST', petRoute + '/quit').catch((e) => {
      console.error('[blue-fish-desktop-helper] tray quit failed:', String(e && e.message ? e.message : e));
    });
  }

  function trayBounds() {
    try {
      return tray && tray.getBounds ? tray.getBounds() : null;
    } catch (e) {
      return null;
    }
  }

  async function openMenu() {
    if (!menu) return;
    const snapshot = await buildSnapshot();
    if (snapshot === null) return;
    menu.open(snapshot, trayBounds());
  }

  async function startTray() {
    try {
      // 请求行要携带回调 URL，而端口在 startBridgeCallback 的 listen 回调里才有值（最多等 2s）
      for (let i = 0; isBridge && !callbackUrl() && i < 100; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const snapshot = await buildSnapshot();
      if (snapshot === null) return;
      tray = new Tray(trayIcon());
      tray.setToolTip('蓝色大肥鱼');
      menu = createTrayMenu({
        BrowserWindow,
        ipcMain,
        screen,
        dpi,
        helperDir,
        getSnapshot: buildSnapshot,
        togglePet,
        toggleObs,
        quit: quitApp,
      });
      tray.on('click', () => void openMenu());
      tray.on('right-click', () => void openMenu());
    } catch (e) {
      console.error('[blue-fish-desktop-helper] tray init failed:', String(e && e.message ? e.message : e));
    }
  }

  /** 重读配置并刷新已打开的弹窗；没建托盘时什么都不做（应用模式重建窗口后调用）。 */
  async function refresh() {
    if (!tray || !menu) return;
    try {
      const snapshot = await buildSnapshot();
      if (snapshot === null) menu.close();
      else menu.update(snapshot);
    } catch (e) {
      console.error('[blue-fish-desktop-helper] tray refresh failed:', String(e && e.message ? e.message : e));
    }
  }

  function destroy() {
    if (menu) {
      menu.close();
      menu = null;
    }
    if (!tray) return;
    try {
      tray.destroy();
    } catch (e) {
      console.error('[blue-fish-desktop-helper] tray destroy failed:', String(e && e.message ? e.message : e));
    }
    tray = null;
  }

  return {
    start: startTray,
    refresh,
    exists: () => !!tray,
    destroy,
    snapshot: buildSnapshot,
    togglePet,
    toggleObs,
    quit: quitApp,
  };
}

module.exports = { createTray };
