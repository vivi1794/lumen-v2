/**
 * 本机公网服务监督器
 * ---------------------------------------------------------------------------
 * node scripts/supervise.mjs
 *
 * 之前四个进程（产品后端 / 下载服务 / 分流器 / 隧道）都是各起各的、无人看管：
 *   · 机器重启或睡眠 → 全没了
 *   · 某个进程单独崩了 → 没人拉起来
 *   · 隧道断了 → 公网地址失效，群里发的链接全废，而且**没人知道**
 *
 * 这个监督器解决三件事：
 *   ① 盯住四个进程，死了就拉起来
 *   ② 隧道重连后，把**新地址**写进 deploy/tunnel-url.txt，并（可选）推 webhook
 *   ③ 自己也扛得住：父进程退出时子进程照样活着（detached + unref）
 *
 * 用法：
 *   node scripts/supervise.mjs              # 前台跑（看日志）
 *   node scripts/supervise.mjs --daemon     # 后台跑
 *
 * 停止：
 *   taskkill /PID <supervisor.pid> /T /F
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')), '..');
const LOG_DIR = path.resolve(process.env.LUMEN_RUNTIME_DIR || path.join(ROOT, 'data', 'runtime'));
fs.mkdirSync(LOG_DIR, { recursive: true });

const CF = process.env.LUMEN_CLOUDFLARED || 'cloudflared';
const TUNNEL_LOG = path.join(LOG_DIR, 'tunnel.log');
const URL_FILE = path.join(LOG_DIR, 'tunnel-url.txt');
const PID_FILE = path.join(LOG_DIR, 'supervisor.pid');
const WEBHOOK = process.env.TUNNEL_WEBHOOK || '';

/* ------------------------------------------------------------------ 守护模式 */
/*
 * --daemon：把自己再起一个 detached 副本，然后父进程退出。
 *
 * 为什么需要：前台跑的话，启动它的那个任务一结束，
 * 监督器就跟着被收走（这正是之前「隔一夜全死」的原因之一）。
 * detached + unref 之后它能活过父进程。
 */
if (process.argv.includes('--daemon')) {
  const out = fs.openSync(path.join(LOG_DIR, 'supervisor.log'), 'a');
  const child = spawn(process.execPath, [new URL(import.meta.url).pathname.replace(/^\//, '')], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', out, out],
    detached: true,
  });
  child.unref();
  console.log(`监督器已转入守护模式，PID ${child.pid}`);
  console.log(`日志：${path.join(LOG_DIR, 'supervisor.log')}`);
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

/* -------------------------------------------------- 子进程：起一个就盯着它 */

const children = new Map(); // name → { proc, cmd, args, cwd, env, restartAt }

function spawnChild(name, cmd, args, opts = {}) {
  const logPath = path.join(LOG_DIR, `${name}.log`);
  const out = fs.openSync(logPath, 'a');
  const proc = spawn(cmd, args, {
    cwd: opts.cwd || ROOT,
    env: { ...process.env, ...(opts.env || {}) },
    stdio: ['ignore', out, out],
    detached: true,
  });
  proc.unref();
  children.set(name, { proc, cmd, args, ...opts });
  say(`${name} 起了 PID ${proc.pid}`);
  return proc;
}

/* ------------------------------------------------------------------ 隧道 */

/**
 * 隧道：cloudflared 的 quick tunnel 一次只支持一个上游，
 * 所以指向本地的分流器（/ → 产品，/downloads/ → 静态文件）。
 *
 * 关键细节：
 *   · 日志每次重开前清空 —— 否则正则会抓到上一次的旧地址
 *   · 拿到地址后立刻写文件 + 可选 webhook 推送
 *   · 429（Cloudflare 限流）要退避重试，不能立刻重连
 */
let currentUrl = '';

async function startTunnel() {
  try { fs.rmSync(TUNNEL_LOG, { force: true }); } catch { /* 没有就算了 */ }
  const out = fs.openSync(TUNNEL_LOG, 'a');
  const proc = spawn(CF, ['tunnel', '--url', 'http://127.0.0.1:4197', '--no-autoupdate'], {
    stdio: ['ignore', out, out],
    detached: true,
  });
  proc.unref();

  for (let i = 0; i < 45; i++) {
    await sleep(1000);
    const text = fs.existsSync(TUNNEL_LOG) ? fs.readFileSync(TUNNEL_LOG, 'utf8') : '';
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(text);
    if (m) {
      currentUrl = m[0];
      fs.writeFileSync(URL_FILE, currentUrl + '\n', 'utf8');
      say(`隧道就绪：${currentUrl}`);
      if (WEBHOOK) {
        fetch(WEBHOOK, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: `光屿 Lumen 新地址：${currentUrl}` }),
        }).catch(() => {});
      }
      return proc;
    }
    if (/429|Tunnelstore request failed/.test(text)) {
      try { process.kill(proc.pid); } catch { /* 已经退了 */ }
      say('隧道被 Cloudflare 限流，60 秒后重试');
      await sleep(60000);
      return startTunnel();
    }
  }
  try { process.kill(proc.pid); } catch { /* 已经退了 */ }
  say('隧道没拿到地址，30 秒后重试');
  await sleep(30000);
  return startTunnel();
}

/* ------------------------------------------------------------------ 启动 */

/**
 * PII 加密密钥。
 *
 * 不能用固定的开发默认值 —— 那个值是公开的，谁照抄部署，
 * 用户的实名信息就等于用一把公开的钥匙加密的。
 *
 * 所以：环境变量优先；否则从本地文件读；都没有就**随机生成一个并落盘**
 * （文件在 .gitignore 里）。这样每个部署的密钥都是自己的。
 */
function resolvePiiKey() {
  if (process.env.GUANGYU_PII_KEY) return process.env.GUANGYU_PII_KEY;
  const keyFile = path.join(LOG_DIR, 'pii-key.txt');
  try {
    const v = fs.readFileSync(keyFile, 'utf8').trim();
    if (v) return v;
  } catch {
    /* 没有这个文件 */ }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyFile, generated, 'utf8');
  console.log('已生成新的 PII 密钥 →', keyFile);
  console.log('  ⚠ 存下来：丢了就解不开已存的实名信息');
  return generated;
}

const ENV = {
  PORT: '4199',
  HOST: '0.0.0.0',
  GUANGYU_DEV_LIMITS: process.env.GUANGYU_DEV_LIMITS || 'off',
  GUANGYU_SMS_COOLDOWN_MS: process.env.GUANGYU_SMS_COOLDOWN_MS || '0',
  GUANGYU_TRUST_PROXY: '1',
  GUANGYU_PII_KEY: resolvePiiKey(),
};

say('监督器启动');

/* 1. 产品后端 */
spawnChild('server', process.execPath, [path.join(ROOT, 'server.js')], { env: ENV });
await sleep(2500);

/* 2. 下载服务（静态文件托管） */
spawnChild('download', process.execPath, [path.join(ROOT, 'scripts', 'download-server.mjs')], {
  env: { LUMEN_DOWNLOAD_DIR: process.env.LUMEN_DOWNLOAD_DIR || path.join(ROOT, 'data', 'dist') },
});

/* 3. 分流器（/ → 产品，/downloads/ → 下载） */
spawnChild('router', process.execPath, [path.join(ROOT, 'scripts', 'tunnel-router.mjs')]);
await sleep(2000);

/* 4. 隧道 */
const tunnel = await startTunnel();
children.set('tunnel', { proc: tunnel, cmd: CF, args: ['tunnel', '--url', 'http://127.0.0.1:4197'] });

/* ---------------------------------------------------------- 守护循环 */

fs.writeFileSync(PID_FILE, String(process.pid), 'utf8');

/**
 * 盯住每个子进程。死了就按它的原始命令拉起来。
 *
 * 隧道特殊处理：重连会产生**新地址**，所以要重新写 URL 文件。
 */
async function watch(name) {
  const child = children.get(name);
  if (!child) return;
  child.proc.on('exit', async () => {
    say(`${name} 退出了，5 秒后重拉`);
    await sleep(5000);
    if (name === 'tunnel') {
      const p = await startTunnel();
      children.set('tunnel', { proc: p, cmd: CF, args: ['tunnel', '--url', 'http://127.0.0.1:4197'] });
      watch('tunnel');
      return;
    }
    spawnChild(name, child.cmd, child.args, { cwd: child.cwd, env: child.env });
    watch(name);
  });
}
for (const name of [...children.keys()]) watch(name);

say('全部就绪');
say(`  应用地址：${currentUrl}/`);
say(`  下载页  ：${currentUrl}/downloads/`);
say(`  地址文件：${URL_FILE}`);
say(`  监督器 PID：${process.pid}（停：taskkill /PID ${process.pid} /T /F）`);

/* 保持活着 */
setInterval(() => {}, 1 << 30);
