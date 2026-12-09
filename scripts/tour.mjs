/**
 * 单页实况截图：node scripts/tour.mjs <用户名> <hash 路径> <文件名>
 * 例：node scripts/tour.mjs lin "/#/arena?tab=mine" 22-arena-mine
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.env.BASE || 'http://127.0.0.1:4173';
const EDGE = process.env.EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const [user, hashPath, outName] = process.argv.slice(2);
const OUT = path.join(process.cwd(), 'data', 'shots');
fs.mkdirSync(OUT, { recursive: true });

const errors = [];
const proc = spawn(
  EDGE,
  ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=9334',
    `--user-data-dir=${path.join(os.tmpdir(), 'gy-tour-' + Date.now())}`, '--hide-scrollbars', 'about:blank'],
  { stdio: 'ignore' },
);
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch('http://127.0.0.1:9334/json/version')).ok) break;
  } catch { /* retry */ }
  await sleep(250);
}
const list = await fetch('http://127.0.0.1:9334/json/list').then((r) => r.json());
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((res) => ws.addEventListener('open', res, { once: true }));

let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params.exceptionDetails.text);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return r.result?.value;
};

await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE + '/' });
await sleep(1400);
await evaluate(
  `fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'${user}',password:'guangyu2026'})}).then(r=>r.status)`,
);
await send('Page.navigate', { url: BASE + (hashPath || '/') });
await sleep(1800);
const { data } = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(OUT, `${outName || 'tour'}.png`), Buffer.from(data, 'base64'));
ws.close();
proc.kill();
await sleep(300);
console.log(errors.length ? `前端错误: ${errors.join(' | ')}` : '截图完成，无前端错误');
console.log(path.join(OUT, `${outName || 'tour'}.png`));
