'use strict';
/**
 * 设置窗口专用的预加载脚本：只暴露设置框需要的两个方法。
 *
 * 单独一个文件，是为了和主窗口的 preload（preload.js，刻意为空）区分开：
 * 主窗口在远程模式下加载的是远程服务器的内容，绝不能拿到写接口。
 * 另外主进程侧还会校验 IPC 来源必须是本地 settings.html（双保险）。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lumen', {
  getConfig: () => ipcRenderer.invoke('lumen:get-config'),
  setConfig: (config) => ipcRenderer.invoke('lumen:set-config', config),
});
