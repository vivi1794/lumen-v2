/**
 * 生成 Android 应用图标（零依赖）：
 *   用无头 Edge + CDP 把 public/favicon.svg 渲染成各密度的 PNG，
 *   直接写进 android/app/src/main/res 下的 mipmap 目录。
 *
 * 产出：
 *   mipmap-<dpi>/ic_launcher.png           方形启动图标（48/72/96/144/192）
 *   mipmap-<dpi>/ic_launcher_round.png     圆形启动图标（同样尺寸）
 *   mipmap-<dpi>/ic_launcher_foreground.png 自适应图标前景（108/162/216/324/432，透明底，logo 在安全区内）
 *
 * 用法：node mobile/build/make-icons.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const BUILD_DIR = path.dirname(fileURLToPath(import.meta.url));
const MOBILE_DIR = path.dirname(BUILD_DIR);
const RES_DIR = path.join(MOBILE_DIR, 'android', 'app', 'src', 'main', 'res');
const SVG_FILE = path.join(MOBILE_DIR, '..', 'public', 'favicon.svg');
const EDGE = process.env.EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const CDP_PORT = 9335;

// 启动图标尺寸（dpi → 像素）
const LAUNCHER = [
  ['mipmap-mdpi', 48],
  ['mipmap-hdpi', 72],
  ['mipmap-xhdpi', 96],
  ['mipmap-xxhdpi', 144],
  ['mipmap-xxxhdpi', 192],
];
// 自适应图标前景尺寸：108dp 的画布，logo 只占中间 66dp 的安全区
const FOREGROUND = [
  ['mipmap-mdpi', 108],
  ['mipmap-hdpi', 162],
  ['mipmap-xhdpi', 216],
  ['mipmap-xxhdpi', 324],
  ['mipmap-xxxhdpi', 432],
];

const svg = fs.readFileSync(SVG_FILE, 'utf8');

const proc = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${path.join(os.tmpdir(), 'gy-android-icon-' + Date.now())}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

async function waitPort() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      if (r.ok) return;
    } catch {
      /* retry */
    }
    await sleep(250);
  }
  throw new Error('浏览器调试端口未就绪');
}

await waitPort();
const list = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});

let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject, method } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject, method });
    ws.send(JSON.stringify({ id, method, params }));
  });

await send('Page.enable');
await send('Emulation.setDefaultBackgroundColorOverride', { r: 0, g: 0, b: 0, a: 0 });

/** 渲染一段 HTML（尺寸 size 像素）并截图保存到 file */
async function render(size, html, file) {
  await send('Emulation.setDeviceMetricsOverride', {
    width: size,
    height: size,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Page.navigate', { url: 'data:text/html;charset=utf-8,' + encodeURIComponent(html) });
  await sleep(250);
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const buf = Buffer.from(shot.data, 'base64');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  console.log(`  · ${path.relative(MOBILE_DIR, file)}  ${buf.length} 字节`);
}

const page = (inner, size) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;overflow:hidden;background:transparent}
.box{width:${size}px;height:${size}px;overflow:hidden}
.box>svg{display:block;width:100%;height:100%}
</style></head><body>${inner}</body></html>`;

// 方形 / 圆形启动图标：SVG 自带深色圆角底
for (const [dir, size] of LAUNCHER) {
  await render(size, page(`<div class="box">${svg}</div>`, size), path.join(RES_DIR, dir, 'ic_launcher.png'));
  await render(
    size,
    page(`<div class="box" style="border-radius:50%">${svg}</div>`, size),
    path.join(RES_DIR, dir, 'ic_launcher_round.png'),
  );
}

// 自适应图标前景：透明画布 + 居中 logo（占安全区 66/108）
for (const [dir, size] of FOREGROUND) {
  const inner = Math.round((size * 66) / 108);
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;overflow:hidden;background:transparent}
.wrap{width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center}
.box{width:${inner}px;height:${inner}px;overflow:hidden}
.box>svg{display:block;width:100%;height:100%}
</style></head><body><div class="wrap"><div class="box">${svg}</div></div></body></html>`;
  await render(size, html, path.join(RES_DIR, dir, 'ic_launcher_foreground.png'));
}

ws.close();
proc.kill();
await sleep(300);
console.log('\nAndroid 图标已生成。');
