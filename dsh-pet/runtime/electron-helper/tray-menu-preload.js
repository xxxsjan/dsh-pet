'use strict';
/**
 * 托盘弹窗 preload：只暴露快照与四个动作，不把 ipcRenderer 整个递给页面。
 * @module dsh-pet/runtime/electron-helper/tray-menu-preload
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('trayMenu', {
  getState() {
    return ipcRenderer.invoke('tray-menu:ready');
  },
  onState(cb) {
    ipcRenderer.on('tray-menu:state', (_event, state) => cb(state));
  },
  togglePet(id) {
    return ipcRenderer.invoke('tray-menu:pet', String(id));
  },
  toggleObs() {
    return ipcRenderer.invoke('tray-menu:obs');
  },
  quit() {
    return ipcRenderer.invoke('tray-menu:quit');
  },
  close() {
    return ipcRenderer.invoke('tray-menu:close');
  },
});
