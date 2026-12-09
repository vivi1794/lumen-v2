# 光屿 Lumen · 打包分发实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把光屿 Lumen 打成可下载安装的桌面应用（Windows .exe）与手机应用（Android .apk），默认本地自带数据、也可配置连接远程服务器。

**Architecture:** 应用本体**零依赖**这一硬约束**完全不变**——打包只是在外面套壳。桌面端用 Electron，主进程用 `ELECTRON_RUN_AS_NODE=1` 把**原样的 `server.js`** 跑成一个子进程（数据目录重定向到用户数据目录），窗口加载 `127.0.0.1:<port>`；"连接远程"模式则直接加载远程 URL。移动端用 Capacitor 生成 Android 工程，本地只放一个"填服务器地址"的配置壳页。

**Tech Stack:** Electron 45 + electron-builder 26（NSIS）· Capacitor 8 + Gradle + Android SDK · 构建期依赖装在 `desktop/` 与 `mobile/` 子目录，**应用运行时仍零依赖**

**设计文档：** `docs/superpowers/specs/2026-11-14-lumen-v2-design.md`

---

## Global Constraints

- **应用运行时零依赖**：`server.js` / `lib/` / `public/` **不得引入任何 npm 包**。`desktop/` 与 `mobile/` 里的依赖是**构建期**依赖，只存在于各自子目录，不进入应用运行时。
- **业务代码零改动**：打包不得修改 `server.js` / `lib/*.js` 的业务逻辑。需要的行为差异一律用**环境变量**（如 `GUANGYU_DATA` / `GUANGYU_HOST`）或 Electron 主进程编排解决。
- **数据目录必须可写**：Windows 的 `C:\Program Files` 是只读的，运行时数据必须落在用户数据目录（Electron `app.getPath('userData')`），不能落在安装目录。
- **国内镜像**：Electron 二进制与 electron-builder 的 NSIS/wine 组件都要走 npmmirror，否则 GitHub 下载会卡死。环境变量：`ELECTRON_MIRROR`、`ELECTRON_BUILDER_BINARIES_MIRROR`。
- **构建时必须能联网**：npm registry 与 npmmirror 已验证可达；Gradle 分发走 `services.gradle.org`（腾讯镜像备用）。
- **本机没有 git 之外的构建前提**：JDK 21 与 Android SDK 装在 `E:\codex\tools\` 下，不写系统 PATH。
- **工作目录**：`E:\codex\guangyu-src\lumen-v2`
- **不要 `npm install` 到项目根目录**：依赖只装在 `desktop/` 与 `mobile/` 子目录。

---

## File Structure

```
guangyu/
├─ desktop/                     # 【新】Electron 桌面应用
│  ├─ package.json              # electron / electron-builder（构建期依赖）
│  ├─ main.js                   # 主进程：起服务、开窗口、托盘、设置
│  ├─ preload.js                # 最小预加载（不暴露多余能力）
│  ├─ server-config.js          # 远程模式配置读写（放在用户数据目录）
│  └─ build/icon.ico            # 应用图标
├─ mobile/                      # 【新】Capacitor Android 应用
│  ├─ package.json              # @capacitor/*（构建期依赖）
│  ├─ capacitor.config.json
│  ├─ www/index.html            # 本地配置壳页：填服务器地址后跳转
│  └─ android/                  # npx cap add android 生成
└─ docs/
   └─ 分发说明.md                # 【新】安装与使用说明
```

---

# Task 1: Electron 桌面应用

**Files:**
- Create: `desktop/package.json`、`desktop/main.js`、`desktop/preload.js`、`desktop/build/icon.ico`
- Modify: 无（**不得改动 `server.js` / `lib/` / `public/`**）
- Produce: `E:\codex\guangyu-src\lumen-v2\desktop\release\光屿Lumen-Setup-<version>.exe`

**Interfaces:**
- Consumes: 现有的 `server.js`（通过 `ELECTRON_RUN_AS_NODE=1` 作为子进程运行）
- Produces: 打包产物 `.exe` 安装包；运行时配置 `userData/desktop-config.json`

- [ ] **Step 1: 写 `desktop/main.js`**

要求（逐条对照实现）：

1. **配置读写**：`<userData>/desktop-config.json`，结构 `{ mode: 'local' | 'remote', remoteUrl: string }`，默认 `{ mode: 'local', remoteUrl: '' }`。读写要容错（文件不存在/JSON 损坏 → 回退默认）。
2. **本地模式**：
   - 用 `net.createServer().listen(0)` 找一个空闲端口
   - `spawn(process.execPath, [serverEntry], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', GUANGYU_DATA: dataDir, GUANGYU_HOST: '127.0.0.1', GUANGYU_PORT: String(port) } })`
     - `serverEntry` 指向**打包进 asar 的** `server.js`（见 §"打包配置"）
     - `dataDir` = `path.join(app.getPath('userData'), 'data')`
   - 轮询 `http://127.0.0.1:<port>/api/health`，就绪后 `win.loadURL(...)`；超时（如 20s）则弹错误并退出
3. **远程模式**：`win.loadURL(config.remoteUrl)`，**不启动子进程**
4. **窗口**：`width: 1280, height: 860`，`minWidth: 960`，标题「光屿 Lumen」；加载完成后显示、加载中显示「正在启动…」
5. **托盘**：托盘图标 + 右键菜单（打开主窗口 / 设置服务器地址 / 退出）。退出时先关子进程
6. **设置对话框**：一个原生对话框（`dialog.showMessageBox` + 简单输入，或 `BrowserWindow` 加载一个本地设置页）让用户填远程地址并切换模式。**不要引入额外的 npm 依赖**（如 electron-store）
7. **子进程退出**：主进程退出前 `child.kill()`，并监听 `child.on('exit')`
8. **单实例锁**：`app.requestSingleInstanceLock()`，第二个实例聚焦已有窗口
9. **数据目录**：`GUANGYU_DATA` 指向用户数据目录，**不要**指向安装目录
10. **不要在日志/界面上泄露**远程密码等敏感信息

- [ ] **Step 2: 写 `desktop/preload.js`**

最小实现即可（当前前端不需要 Node 能力）。`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。若确实需要暴露能力，只暴露 `window.lumen = { getConfig, setConfig }` 这类明确的方法。

- [ ] **Step 3: 写 `desktop/package.json`**

```json
{
  "name": "lumen-desktop",
  "version": "2.0.0",
  "description": "光屿 Lumen 桌面应用",
  "main": "main.js",
  "private": true,
  "scripts": {
    "start": "electron .",
    "dist": "electron-builder --win --x64"
  },
  "devDependencies": {
    "electron": "^45.3.2",
    "electron-builder": "^26.18.0"
  },
  "build": {
    "appId": "com.lumen.photo",
    "productName": "光屿 Lumen",
    "directories": { "output": "release" },
    "files": [
      "main.js",
      "preload.js",
      "../server.js",
      "../lib/**/*",
      "../public/**/*",
      "../scripts/seed.mjs"
    ],
    "asar": true,
    "win": {
      "target": [{ "target": "nsis", "arch": ["x64"] }],
      "icon": "build/icon.ico",
      "artifactName": "光屿Lumen-Setup-${version}.${ext}"
    },
    "nsis": {
      "oneClick": false,
      "allowToChangeInstallationDirectory": true,
      "createDesktopShortcut": true,
      "createStartMenuShortcut": true,
      "shortcutName": "光屿 Lumen"
    }
  }
}
```

> `files` 里的 `../server.js` 等是**相对 `desktop/` 的上级**——electron-builder 支持这种写法，但**必须实测确认 asar 内路径正确**。
> `../scripts/seed.mjs` 是为了首次启动时灌演示数据（见 Step 5）。

- [ ] **Step 4: 做图标**

`desktop/build/icon.ico` 需要 **多尺寸 ICO**（至少 16/24/32/48/64/128/256）。
**不要引入图形库**。可行做法：
- 用 Node 写一个极小的 ICO 编码器（ICO 头 + PNG 目录项；每个尺寸内嵌 PNG）
- PNG 用 `node:zlib` 手写（IHDR/IDAT/IEND + deflate）——**可行**，但要画品牌标记
- 或者：先用 Edge CDP（复用 `scripts/shoot.mjs` 的做法）把 `public/favicon.svg` 渲染成各尺寸 PNG，再用自写 ICO 容器把 PNG 塞进去

**验收**：生成的 .ico 能被 Windows 正确识别为多尺寸图标。

- [ ] **Step 5: 首次启动灌演示数据**

在 `main.js` 里：本地模式下，若 `<userData>/data/app.db` **不存在**，则先用同样的 `ELECTRON_RUN_AS_NODE=1` 跑一次 `scripts/seed.mjs`（同样把 `GUANGYU_DATA` 指到用户数据目录），再启动服务。
注意 `seed.mjs` 会 import `../lib/db.js`——在 asar 内相对路径仍然有效。

- [ ] **Step 6: 安装依赖并验证开发态运行**

```powershell
$env:PATH = 'C:\Program Files\nodejs;' + $env:PATH
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
Set-Location 'E:\codex\guangyu-src\lumen-v2\desktop'
npm.cmd install
npm.cmd start
```

**必须验证**：
1. Electron 窗口能打开，显示「发现」页
2. `<userData>/data/app.db` 被创建（**不在安装目录**）
3. 子进程里 `node:sqlite` 可用（**Electron 的 Node 构建是否带 `node:sqlite` 必须实测**）
   - 若不可用：改为**在安装资源里附带一份官方 `node.exe`**，用 `spawn(embeddedNode, [server.js], ...)` 跑服务，代价是安装包变大约 80MB。**先实测再决定**。
4. 托盘图标与右键菜单可用
5. 「设置服务器地址」能切换到远程模式

- [ ] **Step 7: 打包出 .exe**

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
npm.cmd run dist
```

**产物**：`desktop/release/光屿Lumen-Setup-2.0.0.exe`
**未签名**：没有代码签名证书，Windows SmartScreen 会提示"未知发布者"——**这是预期行为**，要在文档里写清楚。

- [ ] **Step 8: 验证安装包**

安装到一台干净目录 → 启动 → 确认能进首页、能发作品、数据落在用户目录 → 卸载无残留。

- [ ] **Step 9: 提交**

```bash
git add desktop/
git commit -m "feat(desktop): Electron 桌面应用与 Windows 安装包"
```

---

# Task 2: Android 应用（Capacitor）

**Files:**
- Create: `mobile/package.json`、`mobile/capacitor.config.json`、`mobile/www/index.html`
- Generate: `mobile/android/`（`npx cap add android`）
- Produce: `E:\codex\guangyu-src\lumen-v2\mobile\android\app\build\outputs\apk\debug\app-debug.apk`

**Interfaces:**
- Consumes: `@capacitor/preferences` 存服务器地址；WebView 加载该地址
- Produces: `.apk` 安装包

- [ ] **Step 1: 装 Android 工具链**（主控负责，见 PKG-0）

需要 `E:\codex\tools\jdk21` 与 `E:\codex\tools\android-sdk`，并设置：
- `JAVA_HOME=E:\codex\tools\jdk21`
- `ANDROID_HOME=E:\codex\tools\android-sdk`
- `ANDROID_SDK_ROOT` 同上

- [ ] **Step 2: 写 `mobile/package.json` 与 `capacitor.config.json`**

```json
{
  "name": "lumen-mobile",
  "version": "2.0.0",
  "private": true,
  "scripts": {
    "sync": "cap sync android",
    "apk": "cap sync android && cd android && gradlew.bat assembleDebug"
  },
  "dependencies": {
    "@capacitor/android": "^8.6.2",
    "@capacitor/core": "^8.6.2",
    "@capacitor/preferences": "^8.0.1"
  },
  "devDependencies": {
    "@capacitor/cli": "^8.6.2"
  }
}
```

```json
{
  "appId": "com.lumen.photo",
  "appName": "光屿 Lumen",
  "webDir": "www",
  "android": { "allowMixedContent": false }
}
```

- [ ] **Step 3: 写 `mobile/www/index.html`（配置壳页）**

一个**不依赖远程服务器的本地页面**：
- 读 `@capacitor/preferences` 里存的 `serverUrl`
- 有值 → `location.replace(serverUrl)`
- 无值 → 显示一个表单让用户填服务器地址 + 「连接」按钮，存进 Preferences 后跳转
- 纯 HTML + 原生 JS，**不引三方前端库**

- [ ] **Step 4: 生成并构建 Android 工程**

```powershell
$env:PATH = 'C:\Program Files\nodejs;' + $env:PATH
$env:JAVA_HOME = 'E:\codex\tools\jdk21'
$env:ANDROID_HOME = 'E:\codex\tools\android-sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
Set-Location 'E:\codex\guangyu-src\lumen-v2\mobile'
npm.cmd install
npx.cmd cap add android
npx.cmd cap sync android
cd android
.\gradlew.bat assembleDebug
```

Gradle 首次运行会下载发行版与依赖，**慢是正常的**。若 `services.gradle.org` 卡住，改用腾讯镜像：
`$env:GRADLE_DISTRIBUTION_URL` 或在 `android/gradle/wrapper/gradle-wrapper.properties` 里改 `distributionUrl`。

- [ ] **Step 5: 验证 .apk**

- `app-debug.apk` 能安装到 Android 设备/模拟器
- 首次启动显示配置页 → 填入服务器地址 → 跳转到该站点并能正常登录/浏览
- 应用名、图标正确

- [ ] **Step 6: 提交**

```bash
git add mobile/
git commit -m "feat(mobile): Capacitor Android 应用与 apk 构建"
```

> `mobile/android/` 里会有大量生成文件。若 `.gitignore` 未忽略 `mobile/android/app/build/`，
> 请把构建产物目录加进 `.gitignore`（`mobile/android/app/build/`、`mobile/android/.gradle/`、`mobile/android/build/`）。

---

# Task 3: 分发文档

**Files:**
- Create: `docs/分发说明.md`
- Modify: `README.md`（加一节指向分发说明）

- [ ] **Step 1: 写 `docs/分发说明.md`**

必须写清楚：

1. **PC 端**：产物路径、安装步骤、首次启动行为（本地演示数据已灌好）、
   **SmartScreen 未知发布者的原因与绕过方式**（"更多信息 → 仍要运行"）、
   如何切换到远程服务器、数据存在哪（`%APPDATA%\光屿 Lumen\data`）、如何卸载。
2. **Android 端**：产物路径、侧载安装步骤（需在系统设置里允许"安装未知来源应用"）、
   首次启动要填服务器地址。
3. **iOS**：本轮**不做**，写明原因（需要 macOS + Xcode + 苹果开发者账号）与后续做法。
4. **服务器模式怎么开**：改 `HOST=0.0.0.0` + 防火墙放行，或用反向代理上 HTTPS。
5. **安全提示**：演示账号密码不要用于真实环境；改密码、关开放注册、备份方法。

- [ ] **Step 2: README 加一节**

在 README 末尾加「## 打包分发」小节，链接到 `docs/分发说明.md`，并列出产物文件名。

- [ ] **Step 3: 提交**

```bash
git add docs/分发说明.md README.md
git commit -m "docs: 打包分发说明"
```

---

## 验收标准

- [ ] `desktop/release/光屿Lumen-Setup-2.0.0.exe` 存在，可安装、可启动、可卸载
- [ ] 安装后数据落在用户数据目录，**不在** `C:\Program Files`
- [ ] 应用内可切换"本地 / 远程服务器"两种模式
- [ ] `mobile/android/app/build/outputs/apk/debug/app-debug.apk` 存在，可安装、可启动
- [ ] Android 应用首次启动能填服务器地址并跳转
- [ ] **`server.js` / `lib/` / `public/` 的业务代码零改动**（`git diff` 可验证）
- [ ] 应用运行时**不引入任何 npm 依赖**
- [ ] 现有测试仍全绿：`node scripts/test-api.mjs` 0 失败、`node scripts/test-unit.mjs` 全绿
