'use strict';
/**
 * 托盘自绘弹窗的窗口与 IPC：原生菜单只有 checkbox，换成无边框窗口才能画 switch。
 *
 * 快照与动作都从 tray.js 注入；本模块只管窗口位置、生命周期和频道校验，不持有配置副本做判定。
 * 应用模式切换后宿主会在同进程重建 UI 并触发 refresh，已打开的弹窗靠 pushFresh 拿到权威状态。
 * @module dsh-pet/runtime/electron-helper/main/tray-menu
 */

const path = require('node:path');

const READY = 'tray-menu:ready';
const STATE = 'tray-menu:state';
const PET = 'tray-menu:pet';
const OBS = 'tray-menu:obs';
const QUIT = 'tray-menu:quit';
const CLOSE = 'tray-menu:close';

/**
 * 造弹窗控制器。
 *
 * @param deps.BrowserWindow - Electron BrowserWindow。
 * @param deps.ipcMain - Electron ipcMain。
 * @param deps.screen - Electron screen。
 * @param deps.dpi - DPI 能力（forcedScale / primaryScale）。
 * @param deps.helperDir - runtime/electron-helper 目录（页面与 preload 在其中）。
 * @param deps.getSnapshot - 读当前托盘快照（tray.js）。
 * @param deps.togglePet - 翻转某只宠物的桌面位（tray.js）。
 * @param deps.toggleObs - 翻转窗口捕获（tray.js）。
 * @param deps.quit - 退出入口（tray.js）。
 */
function createTrayMenu({ BrowserWindow, ipcMain, screen, dpi, helperDir, getSnapshot, togglePet, toggleObs, quit }) {
  let win = null;
  let currentSnapshot = null;
  let registered = false;

  /** 与设置窗同口径：DPI 线性化把 DSF 锁成 1，这里补回真实主屏缩放。 */
  const uiScale = () => {
    const forced = Number(dpi && dpi.forcedScale) || 0;
    const primary = Number(dpi && dpi.primaryScale) || 0;
    return forced > 0 && primary > 0 ? primary / forced : 1;
  };

  const sizeFor = (snapshot) => {
    const scale = uiScale();
    // 高度按 tray-menu.html 实测：卡片边距/标题/分隔线/窗口模式行固定 115，每只宠物 42，退出 40。
    // 尺寸多给会让整块卡片悬在托盘上方（多出的透明区还会吞点击），少给则压出滚动条；
    // 末尾 2px 只是吸收缩放取整的亚像素误差，卡片本来就贴窗口底，这点余量落在列表里。
    const height = 117 + snapshot.pets.length * 42 + (snapshot.canQuit ? 40 : 0);
    return { width: Math.round(244 * scale), height: Math.round(Math.min(560, height) * scale) };
  };

  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

  /** 贴托盘图标上方、图标居窗口水平中线；上方不够就落到下方。图标被收进溢出区时按光标位置兜底。 */
  function positionFor(size, anchor) {
    const scale = uiScale();
    const usable =
      anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y) && anchor.width > 0 && anchor.height > 0
        ? anchor
        : Object.assign({ width: 0, height: 0 }, screen.getCursorScreenPoint());
    const display = screen.getDisplayMatching ? screen.getDisplayMatching(usable) : screen.getPrimaryDisplay();
    const area = display.workArea || display.bounds;
    const margin = Math.round(8 * scale);
    let x = Math.round(usable.x + usable.width / 2 - size.width / 2);
    let y = Math.round(usable.y - size.height - 4);
    if (y < area.y + margin) y = Math.round(usable.y + usable.height + 4);
    return {
      x: Math.round(clamp(x, area.x + margin, area.x + area.width - size.width - margin)),
      y: Math.round(clamp(y, area.y + margin, area.y + area.height - size.height - margin)),
      width: size.width,
      height: size.height,
    };
  }

  function close() {
    const old = win;
    win = null;
    if (old && !old.isDestroyed()) old.close();
  }

  function ensureWindow(snapshot) {
    if (win && !win.isDestroyed()) return win;
    const scale = uiScale();
    const size = sizeFor(snapshot);
    const created = new BrowserWindow({
      width: size.width,
      height: size.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        zoomFactor: scale,
        preload: path.join(helperDir, 'tray-menu-preload.js'),
      },
    });
    // 失焦即关：它没有系统菜单的自动 dismiss，留着会盖住用户随后点开的窗口。
    created.on('blur', close);
    created.on('closed', () => {
      if (win === created) win = null;
    });
    created.loadFile(path.join(helperDir, 'tray-menu.html')).catch((e) => {
      console.error('[blue-fish-desktop-helper] tray menu load failed:', String(e && e.message ? e.message : e));
      close();
    });
    win = created;
    return created;
  }

  /** 只接受弹窗自己的请求：别的渲染页即使拿到同一套频道也调不动托盘动作。 */
  const fromMenu = (event) => {
    const sender = BrowserWindow.fromWebContents ? BrowserWindow.fromWebContents(event.sender) : null;
    return !!win && !win.isDestroyed() && sender === win;
  };

  async function pushFresh() {
    try {
      const next = await getSnapshot();
      if (next) update(next);
    } catch (e) {
      console.error('[blue-fish-desktop-helper] tray menu refresh failed:', String(e && e.message ? e.message : e));
    }
  }

  function update(snapshot) {
    currentSnapshot = snapshot;
    if (!win || win.isDestroyed()) return;
    win.webContents.send(STATE, snapshot);
  }

  function register() {
    if (registered) return;
    registered = true;
    ipcMain.handle(READY, (event) => (fromMenu(event) ? currentSnapshot : null));
    ipcMain.handle(PET, async (event, id) => {
      if (!fromMenu(event)) return { ok: false, error: 'forbidden' };
      const result = await togglePet(id);
      await pushFresh();
      return result;
    });
    ipcMain.handle(OBS, async (event) => {
      if (!fromMenu(event)) return { ok: false, error: 'forbidden' };
      const result = await toggleObs();
      await pushFresh();
      return result;
    });
    ipcMain.handle(QUIT, (event) => {
      if (!fromMenu(event)) return;
      quit();
      close();
    });
    ipcMain.handle(CLOSE, (event) => {
      if (fromMenu(event)) close();
    });
  }

  register();

  return {
    open(snapshot, anchor) {
      currentSnapshot = snapshot;
      const created = ensureWindow(snapshot);
      const bounds = positionFor(sizeFor(snapshot), anchor);
      created.setBounds(bounds, false);
      created.show();
      created.focus();
    },
    update,
    close,
  };
}

module.exports = { createTrayMenu };
