; 光屿 Lumen —— NSIS 自定义卸载动作
;
; 这里**刻意不删任何用户数据**。
;
; 打包版的用户数据在 %APPDATA%\光屿 Lumen（main.js 里 app.setPath('userData', …)），
; 里面有作品、账号、积分和 desktop-config.json。卸载时静默删掉这些，
; 用户重装后会以为数据丢了 —— 所以保留。
;
; electron-builder 默认也不会删 %APPDATA%\<name>（deleteAppDataOnUninstall 默认 false），
; 曾经在这里加过 `RMDir /r "$APPDATA\光屿 Lumen"`，现已移除。
;
; 卸载只做 electron-builder 的默认动作：删安装目录、桌面/开始菜单快捷方式、注册表卸载项。
; 想彻底清干净的话，用户自己删 %APPDATA%\光屿 Lumen 即可。
