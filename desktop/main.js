'use strict';
/**
 * 光屿 Lumen 桌面应用 —— 主进程
 *
 * 职责边界：本文件只做编排（配置 → 起服务 → 开窗口 → 托盘 → 设置），
 * 业务逻辑一行都不动，全部留在仓库根的 server.js 里。
 *
 * 服务进程：把 server.js 原样交给 Electron 自带的 Node 跑
 * （ELECTRON_RUN_AS_NODE=1），业务代码零改动。
 * 数据目录：<userData>/data（Program Files 是只读的，绝不能写安装目录）。
 */

const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const APP_TITLE = '光屿 Lumen';
const REDACTED = '****';
const HEALTH_TIMEOUT_MS = 20_000;

// ---------------------------------------------------------------- 路径

// 打包后 server.js 位于 app.asar/server/（见 desktop/package.json 的 build.files 映射）；
// 开发态它就是仓库根目录。两边结构一致，所以种子图片都在 <server>/data/seed-img。
const SERVER_DIR = app.isPackaged ? path.join(__dirname, 'server') : path.join(__dirname, '..');
const SERVER_ENTRY = path.join(SERVER_DIR, 'server.js');
const SEED_ENTRY = path.join(SERVER_DIR, 'scripts', 'seed.mjs');
const SEED_IMG_DIR = path.join(SERVER_DIR, 'data', 'seed-img');

// 打包版与开发版各用各的数据目录，免得互相污染（否则开发时改过的配置会影响装好的应用）
if (app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), APP_TITLE));
}

// 数据目录可以被覆盖：便携安装（数据放 U 盘 / 另一块盘）、多实例并存、
// 以及测试生产模式时把数据放到临时目录。
// 注意：Electron 的 appData 走系统 API，不认 %APPDATA% 环境变量，
// 所以这条覆盖是唯一能把数据挪走的办法。
const USER_DATA_DIR = process.env.GUANGYU_DESKTOP_DATA || app.getPath('userData');

const DATA_DIR = path.join(USER_DATA_DIR, 'data');
const CONFIG_FILE = path.join(USER_DATA_DIR, 'desktop-config.json');
const LOG_FILE = path.join(USER_DATA_DIR, 'logs', 'server.log');

// 设置窗口的页面文件：只有这个页面才允许读写配置
const SETTINGS_FILE = path.join(__dirname, 'settings.html');

let mainWindow = null;
let settingsWindow = null;
let tray = null;
let serverProcess = null;
// 灌演示数据的子进程（也会写 SQLite，同样不能留孤儿）
let seedProcess = null;
// 子进程是否已经退出（serverProcess 会被置空，靠这个标记区分「还没起」和「已经挂了」）
let serverExited = false;
// 主窗口当前应该加载的地址（窗口被关掉后从托盘重新打开时要用它）
let currentUrl = null;

// ---------------------------------------------------------------- 配置读写

const DEFAULT_CONFIG = { mode: 'local', remoteUrl: '' };

/** 读取配置；文件不存在或 JSON 损坏都回退默认值 */
function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return {
      mode: parsed && parsed.mode === 'remote' ? 'remote' : 'local',
      remoteUrl: parsed && typeof parsed.remoteUrl === 'string' ? parsed.remoteUrl : '',
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function writeConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
}

/** 去掉地址里的密码，只留用户名 */
function redactUrl(raw) {
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.password) url.password = REDACTED;
    return url.toString();
  } catch {
    return '';
  }
}

/**
 * 归一化地址：能解析就用 URL 的标准形式（补全协议、补全尾斜杠、百分号编码统一），
 * 解析不了就原样返回（trim 掉首尾空白）。
 *
 * 用来比较「用户填的地址」和「已存的地址」：new URL(...).toString() 会把
 * http://host:4173 变成 http://host:4173/，不归一化的话每次保存都会被判定成
 * 「地址变了」→ 白白重启一次。
 */
function normalizeUrl(raw) {
  if (!raw) return '';
  try {
    return new URL(raw).toString();
  } catch {
    return String(raw).trim();
  }
}

/**
 * 用户在设置框里看到的是脱敏后的地址。若他没动密码位（还是 ****），
 * 就把之前存的密码还原回去，避免用户被迫重新输一遍。
 */
function restoreSecret(typed, stored) {
  if (!typed.includes(REDACTED) || !stored) return typed;
  try {
    const oldUrl = new URL(stored);
    const newUrl = new URL(typed);
    if (oldUrl.username === newUrl.username && oldUrl.password) {
      newUrl.password = decodeURIComponent(oldUrl.password);
    }
    return newUrl.toString();
  } catch {
    return typed;
  }
}

// ---------------------------------------------------------------- 窗口

const LOADING_HTML =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    '<!doctype html><meta charset="utf-8"><title>' + APP_TITLE + '</title>' +
      '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;' +
      'background:#0b0b0c;color:#e0a75e;font:16px/1.6 system-ui,\'Microsoft YaHei\',sans-serif">' +
      '正在启动…</body>',
  );

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: APP_TITLE,
    show: false,
    backgroundColor: '#0b0b0c',
    // 顶栏那一条「文件 / 编辑 / 视图 / 窗口 / 帮助」不显示。
    // 这些功能在托盘右键菜单里都有（打开主窗口 / 设置服务器地址 / 退出），
    // 所以移除菜单栏不会让用户失去任何入口。
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // 彻底去掉菜单栏：不只是自动隐藏，Alt 也唤不出来
  mainWindow.setMenuBarVisibility(false);
  mainWindow.setMenu(null);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  // 菜单栏去掉后，F12 / Ctrl+R 这两个快捷键也一起没了（原来由菜单项的 accelerator 提供）。
  // 这里手动补回来 —— 开发者工具和重新加载是排查问题时的刚需。
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12') {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
      return;
    }
    if (input.key === 'r' && (input.control || input.meta)) {
      event.preventDefault();
      mainWindow.reload();
    }
  });
  // 页面标题不覆盖窗口标题
  mainWindow.on('page-title-updated', (event) => {
    event.preventDefault();
    mainWindow.setTitle(APP_TITLE);
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showWindow() {
  // 窗口被关掉后（应用还留在托盘里），从托盘再打开时要重新建一个窗口
  if (!mainWindow) {
    createMainWindow();
    mainWindow.loadURL(currentUrl || LOADING_HTML);
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---------------------------------------------------------------- 应用菜单
/**
 * 应用菜单栏。
 *
 * Windows / Linux 上**不设**菜单 —— 顶栏那条「文件 / 编辑 / 视图 / 窗口 / 帮助」
 * 用户明确要求隐藏。原本挂在这里的入口都已挪到托盘右键菜单：
 *   打开主窗口 / 设置服务器地址 / 关于光屿 / 退出   → 托盘
 *   重新加载 / 开发者工具 / 全屏                   → 托盘与快捷键（Ctrl+R / F12）
 *
 * macOS 上系统会自己加一套「应用名 / 文件 / 编辑…」，不需要我们重复造。
 */
function buildAppMenu() {
  if (process.platform === 'darwin') return;
  // 显式置空：不清的话 Electron 会给窗口挂上默认菜单栏
  Menu.setApplicationMenu(null);
}

// ---------------------------------------------------------------- 托盘

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png'));
  const image = icon.isEmpty()
    ? nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.ico'))
    : icon;
  tray = new Tray(image);
  tray.setToolTip(APP_TITLE);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开主窗口', click: showWindow },
      { label: '设置服务器地址…', click: openSettings },
      { type: 'separator' },
      { label: '重新加载', click: reloadWindow },
      { label: '开发者工具', click: toggleDevTools },
      { label: '全屏', click: toggleFullScreen },
      { type: 'separator' },
      { label: '关于光屿', click: showAbout },
      { label: '退出', click: () => app.quit() },
    ]),
  );
  tray.on('double-click', showWindow);
}

/** 重新加载主窗口 */
function reloadWindow() {
  showWindow();
  if (mainWindow) mainWindow.reload();
}

/** 开发者工具 */
function toggleDevTools() {
  showWindow();
  if (mainWindow) mainWindow.webContents.toggleDevTools();
}

/** 全屏 / 退出全屏 */
function toggleFullScreen() {
  showWindow();
  if (!mainWindow) return;
  mainWindow.setFullScreen(!mainWindow.isFullScreen());
}

/** 「关于光屿」对话框 —— 原来挂在菜单栏的「帮助」里，菜单栏去掉后挪到托盘 */
function showAbout() {
  dialog.showMessageBox({
    type: 'info',
    title: '关于光屿 Lumen',
    message: '光屿 Lumen',
    detail: '摄影师的作品与现场社区\n版本 ' + app.getVersion(),
  });
}

// ---------------------------------------------------------------- 本地服务

/** 找一个空闲端口（不写死 4173，免得撞车） */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * 起服务子进程。server.js 读的是 PORT / HOST / GUANGYU_DATA 这几个变量名，
 * 这里严格按 server.js 现有的名字传。
 *
 * cwd 必须是一个真实存在的目录：打包后 server.js 在 asar 里，
 * asar 里的路径不是磁盘目录，交给子进程当 cwd 会直接 spawn 失败。
 */
function startServer(port) {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  const logFd = fs.openSync(LOG_FILE, 'a');
  serverExited = false;

  serverProcess = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: USER_DATA_DIR,
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      GUANGYU_DATA: DATA_DIR,
      HOST: '127.0.0.1',
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const relay = (stream) => {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      fs.writeSync(logFd, chunk);
      console.log('[server]', chunk.trimEnd());
    });
  };
  relay(serverProcess.stdout);
  relay(serverProcess.stderr);

  serverProcess.on('error', (err) => {
    console.error('[server] 进程启动失败：', err.message);
  });
  serverProcess.on('exit', (code, signal) => {
    console.log(`[server] 进程已退出 code=${code} signal=${signal}`);
    serverProcess = null;
    serverExited = true;
    try {
      fs.closeSync(logFd);
    } catch {
      /* 已经关过了就算了 */
    }
  });
}

/**
 * 停掉服务子进程。
 *
 * 注意：`app.exit()` 不会触发 `before-quit`（Electron 自己的类型定义里写明了这一点），
 * 所以每一条「非正常退出」的路径都必须显式调用本函数，否则会留下一个孤儿
 * electron.exe（ELECTRON_RUN_AS_NODE=1），占着 SQLite 文件和端口。
 *
 * 返回 Promise：子进程真正退出后 resolve，最多等 3 秒。
 */
function stopServer() {
  const children = [serverProcess, seedProcess].filter(
    (c) => c && c.exitCode === null && c.signalCode === null,
  );
  if (children.length === 0) {
    serverProcess = null;
    seedProcess = null;
    return Promise.resolve();
  }
  serverProcess = null;
  seedProcess = null;
  return new Promise((resolve) => {
    let timer = null;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    for (const child of children) {
      child.once('exit', finish);
      try {
        child.kill();
      } catch {
        /* 已经退了就算了 */
      }
    }
    timer = setTimeout(finish, 3000);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/** 失败退出统一入口：先停子进程，再退出进程 */
async function quitWithCleanup(code = 1) {
  await stopServer();
  app.exit(code);
}

/** 轮询健康检查，等服务真的能应答了再开页面 */
async function waitForHealth(port, timeoutMs = HEALTH_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverExited) {
      throw new Error('本地服务进程意外退出');
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      /* 还没起来，继续等 */
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`本地服务启动超时（${Math.round(timeoutMs / 1000)} 秒）`);
}

/**
 * 首次启动：把种子图片放进数据目录，再灌一次演示数据
 *
 * 生产模式（GUANGYU_DEMO=off）：**不灌演示数据**。
 * 演示数据里有 5 个假用户、14 件假作品，而口令是公开的 ——
 * 真实用户装完第一眼看到的是假内容，这不能带到线上。
 * 关掉之后：应用不建库，服务端启动时自己跑迁移建一个空库，
 * 第一个注册的人自动成为管理员（server.js 里 users.count() === 0 → admin）。
 */
async function seedIfFirstRun() {
  if (fs.existsSync(path.join(DATA_DIR, 'app.db'))) return;

  const demo = process.env.GUANGYU_DEMO !== 'off';
  if (!demo) {
    // 生产模式：只把种子图片备好（万一以后要开演示），库交给服务端建
    const seedImages = path.join(DATA_DIR, 'seed-img');
    if (!fs.existsSync(seedImages) && fs.existsSync(SEED_IMG_DIR)) {
      fs.cpSync(SEED_IMG_DIR, seedImages, { recursive: true });
    }
    console.log('[seed] 生产模式（GUANGYU_DEMO=off）：不灌演示数据');
    return;
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const seedImages = path.join(DATA_DIR, 'seed-img');
  if (!fs.existsSync(seedImages) && fs.existsSync(SEED_IMG_DIR)) {
    fs.cpSync(SEED_IMG_DIR, seedImages, { recursive: true });
  }

  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SEED_ENTRY], {
      cwd: USER_DATA_DIR,
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        GUANGYU_DATA: DATA_DIR,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    seedProcess = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    // 种子的 stdout 里有演示账号口令，不落盘、不进日志
    child.stdout.on('data', (chunk) => console.log('[seed]', chunk.trimEnd()));
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      console.error('[seed] 进程启动失败：', err.message);
      reject(err);
    });
    child.on('exit', (code) => {
      seedProcess = null;
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `灌数据进程退出码 ${code}`));
    });
  });
}

async function startLocalMode() {
  try {
    await seedIfFirstRun();
    const port = await findFreePort();
    startServer(port);
    await waitForHealth(port);
    currentUrl = `http://127.0.0.1:${port}/`;
    await mainWindow.loadURL(currentUrl);
  } catch (err) {
    console.error('[startup] 本地模式启动失败：', err);
    await dialog.showMessageBox({
      type: 'error',
      title: '启动失败',
      message: `${APP_TITLE} 启动失败`,
      detail: String((err && err.message) || err),
    });
    // app.exit() 不会触发 before-quit → 必须先停掉子进程，
    // 否则每次启动失败都会留下一个孤儿 electron.exe 占着数据库和端口。
    await quitWithCleanup(1);
  }
}

// ---------------------------------------------------------------- 远程模式

async function startRemoteMode(remoteUrl) {
  // 远程模式不起子进程，所以这里没有需要清理的 server 进程。
  // 连不上时应用留在托盘里，用户可以从托盘「打开主窗口」重试。
  currentUrl = remoteUrl;
  try {
    await mainWindow.loadURL(remoteUrl);
  } catch (err) {
    await dialog.showMessageBox({
      type: 'error',
      title: '无法连接远程服务器',
      message: `${APP_TITLE} 无法连接远程服务器`,
      detail: `${redactUrl(remoteUrl)}\n${String((err && err.message) || err)}`,
    });
  }
}

// ---------------------------------------------------------------- 设置

function openSettings() {
  if (settingsWindow) {
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 520,
    height: 400,
    title: `设置 · ${APP_TITLE}`,
    parent: mainWindow || undefined,
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    webPreferences: {
      // 设置窗口用**独立的** preload：只暴露配置读写，且主进程侧还会校验来源
      preload: path.join(__dirname, 'preload-settings.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

// ---------------------------------------------------------------- 配置 IPC

/**
 * 判断这次 IPC 是不是来自本地的设置窗口页面。
 *
 * 主窗口在远程模式下会加载**远程服务器**的内容；如果远程页面能调到 set-config，
 * 它就能把应用重定向到攻击者的地址再强制重启。所以这里只认本地 settings.html，
 * 其余来源一律拒绝（哪怕 preload 意外暴露了接口）。
 */
function isSettingsFrame(frame) {
  if (!frame) return false;
  let target;
  try {
    target = new URL(frame.url);
  } catch {
    return false;
  }
  if (target.protocol !== 'file:') return false;

  const decode = (p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  };

  let expected;
  try {
    expected = pathToFileURL(SETTINGS_FILE);
  } catch {
    return false;
  }
  if (decode(target.pathname) === decode(expected.pathname)) return true;

  // 兜底：同一个 app 目录（打包后是 app.asar）下的 settings.html
  try {
    const appDirUrl = pathToFileURL(__dirname + path.sep).href;
    return target.href.startsWith(appDirUrl) && decode(target.pathname).endsWith('/settings.html');
  } catch {
    return false;
  }
}

ipcMain.handle('lumen:get-config', (event) => {
  if (!isSettingsFrame(event.senderFrame)) {
    console.warn('[ipc] 拒绝非设置窗口来源的配置读取请求');
    return { mode: 'local', remoteUrl: '' };
  }
  const config = readConfig();
  return { mode: config.mode, remoteUrl: redactUrl(config.remoteUrl) };
});

ipcMain.handle('lumen:set-config', (event, payload) => {
  if (!isSettingsFrame(event.senderFrame)) {
    console.warn('[ipc] 拒绝非设置窗口来源的配置写入请求');
    return { ok: false, message: '只有设置窗口可以修改服务器配置' };
  }

  const current = readConfig();
  const typed = payload && typeof payload.remoteUrl === 'string' ? payload.remoteUrl.trim() : '';
  let mode = payload && payload.mode === 'remote' ? 'remote' : 'local';

  // 远程分支与本地分支保持一致：没填地址就**保留**已存的地址，不把它抹掉。
  let remoteUrl = current.remoteUrl;
  if (mode === 'remote' && typed) {
    remoteUrl = restoreSecret(typed, current.remoteUrl);
  }
  // 没有地址就别写成远程模式：否则配置写的是远程，实际启动却会按本地跑（两者不一致）
  if (mode === 'remote' && !remoteUrl) {
    mode = 'local';
  }

  try {
    writeConfig({ mode, remoteUrl });
  } catch (err) {
    return { ok: false, message: `配置写入失败：${(err && err.message) || err}` };
  }

  // 比较**归一化后**的地址：new URL(x).toString() 会补尾斜杠，
  // 不归一化的话 http://host:4173 与 http://host:4173/ 会被判成两个地址 → 每次保存都重启
  const changed =
    mode !== current.mode || normalizeUrl(remoteUrl) !== normalizeUrl(current.remoteUrl);
  if (changed) {
    // 模式变了要重启才生效（本地服务要起停，远程地址要换）
    setTimeout(async () => {
      await stopServer();
      app.relaunch();
      app.quit();
    }, 200);
  }
  return { ok: true, mode, remoteUrl: redactUrl(remoteUrl), changed };
});

// ---------------------------------------------------------------- 启动

async function start() {
  createMainWindow();
  mainWindow.loadURL(LOADING_HTML);
  buildAppMenu();
  createTray();

  const config = readConfig();
  if (config.mode === 'remote' && config.remoteUrl) {
    await startRemoteMode(config.remoteUrl);
  } else {
    await startLocalMode();
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  // 窗口全关时**不退出**：托盘图标要留着，用户还能从托盘重新打开主窗口。
  // 只有托盘「退出」/ app.quit() 才真正结束进程（before-quit 里会停掉子进程）。
  app.on('before-quit', () => {
    stopServer();
  });
  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.lumen.photo');
    start().catch(async (err) => {
      console.error('启动失败', err);
      // app.exit() 不触发 before-quit → 显式清理子进程
      await quitWithCleanup(1);
    });
  });
}
