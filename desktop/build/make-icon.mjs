/**
 * 生成桌面应用图标（零依赖）：
 *   1. 用无头 Edge + CDP 把 public/favicon.svg 渲染成各尺寸 PNG
 *   2. 把这些 PNG 塞进一个多尺寸 ICO 容器（Vista+ 支持 PNG 压缩的图标项）
 *
 * 用法：node desktop/build/make-icon.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const BUILD_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.dirname(BUILD_DIR);
const SVG_FILE = path.join(DESKTOP_DIR, '..', 'public', 'favicon.svg');
const OUT_DIR = path.join(BUILD_DIR, 'png');
const EDGE = process.env.EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const CDP_PORT = 9334;

const svg = fs.readFileSync(SVG_FILE, 'utf8');
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;overflow:hidden;background:transparent}
svg{display:block;width:100vw;height:100vh}
</style></head><body>${svg}</body></html>`;

const proc = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${path.join(os.tmpdir(), 'gy-icon-' + Date.now())}`,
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

fs.mkdirSync(OUT_DIR, { recursive: true });
const pngs = [];
for (const size of SIZES) {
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
  fs.writeFileSync(path.join(OUT_DIR, `icon-${size}.png`), buf);
  pngs.push({ size, buf });
  console.log(`  · ${size}x${size} → ${buf.length} bytes`);
}
ws.close();
proc.kill();
await sleep(300);

/**
 * ICO 容器：ICONDIR + N 个 ICONDIRENTRY + 各尺寸的 PNG 数据。
 * 宽/高字段 0 表示 256。
 */
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(pngs.length, 4);

const entries = [];
let offset = 6 + pngs.length * 16;
for (const { size, buf } of pngs) {
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size === 256 ? 0 : size, 0);
  entry.writeUInt8(size === 256 ? 0 : size, 1);
  entry.writeUInt8(0, 2); // 调色板数
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // color planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(buf.length, 8);
  entry.writeUInt32LE(offset, 12);
  entries.push(entry);
  offset += buf.length;
}

const ico = Buffer.concat([header, ...entries, ...pngs.map((p) => p.buf)]);
fs.writeFileSync(path.join(BUILD_DIR, 'icon.ico'), ico);
fs.copyFileSync(path.join(OUT_DIR, 'icon-32.png'), path.join(BUILD_DIR, 'tray.png'));
console.log(`\nicon.ico：${ico.length} 字节，${SIZES.length} 个尺寸`);
