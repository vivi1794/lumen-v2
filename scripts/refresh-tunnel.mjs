/**
 * 换地址：一键重启监督器 → 等新地址 → 可选重出签名 APK
 * ---------------------------------------------------------------------------
 * node scripts/refresh-tunnel.mjs            # 只换地址
 * node scripts/refresh-tunnel.mjs --apk      # 换地址 + 重出带新地址的 APK
 *
 * 之前这个脚本是手工拼的四个 spawn，容易漏步骤、也容易和别的进程抢端口。
 * 现在统一由 scripts/supervise.mjs 负责 —— 它盯着四个进程，死了就拉起来。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')), '..');
const LOG_DIR = path.resolve(process.env.LUMEN_RUNTIME_DIR || path.join(ROOT, 'data', 'runtime'));
const DIST_DIR = path.resolve(process.env.LUMEN_DOWNLOAD_DIR || path.join(ROOT, 'data', 'dist'));
const PID_FILE = path.join(LOG_DIR, 'supervisor.pid');
const URL_FILE = path.join(LOG_DIR, 'tunnel-url.txt');
const wantApk = process.argv.includes('--apk');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 1. 停掉旧的监督器（连同它管的子进程） */
if (fs.existsSync(PID_FILE)) {
  const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
  try {
    // /T 连子进程一起停 —— 否则它们会占着端口，新监督器起不来
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', shell: true });
    console.log('旧监督器已停（PID ' + pid + '）');
  } catch {
    console.log('旧监督器已经不在了');
  }
  fs.rmSync(PID_FILE, { force: true });
}
await sleep(3000);

/* 2. 起新的（守护模式，它自己会脱离） */
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'supervise.mjs'), '--daemon'], {
  cwd: ROOT,
  stdio: 'inherit',
});
await sleep(2000);

/* 3. 等新地址 */
let url = '';
for (let i = 0; i < 150; i++) {
  await sleep(1000);
  if (!fs.existsSync(URL_FILE)) continue;
  const v = fs.readFileSync(URL_FILE, 'utf8').trim();
  // 地址文件里可能是上一次的 —— 跟当前隧道日志对一下
  const log = fs.existsSync(path.join(LOG_DIR, 'tunnel.log'))
    ? fs.readFileSync(path.join(LOG_DIR, 'tunnel.log'), 'utf8')
    : '';
  const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log);
  if (m && m[0] === v) {
    url = v;
    break;
  }
}
if (!url) {
  console.error('\n没等到新地址 —— 看 ' + path.join(LOG_DIR, 'supervisor.log'));
  process.exit(1);
}
console.log('\n新地址:', url);

/* 4. 重出带新地址的 APK */
if (wantApk) {
  execFileSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'build-apk.mjs'), '--server', url],
    { cwd: ROOT, stdio: 'inherit' },
  );
  const apk = path.join(ROOT, 'data', 'apk', '光屿Lumen-server-2.6.0.apk');
  if (fs.existsSync(apk)) {
    fs.mkdirSync(DIST_DIR, { recursive: true });
    const dest = path.join(DIST_DIR, '光屿Lumen-server-2.6.0.apk');
    fs.copyFileSync(apk, dest);
    console.log('已刷新下载目录：', dest);
  }
}

console.log('\n下载地址：');
console.log('  下载页  ' + url + '/downloads/');
console.log('  APK     ' + url + '/downloads/' + encodeURIComponent('光屿Lumen-server-2.6.0.apk'));
console.log('  EXE     ' + url + '/downloads/' + encodeURIComponent('光屿Lumen-Setup-2.6.0.exe'));
console.log('\n注意：地址变了，群里之前发的链接会失效 —— 把新地址同步一下。');
console.log('（群友也可以在 App 里手填地址，不用重出 APK）');
