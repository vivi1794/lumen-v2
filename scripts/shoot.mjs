/**
 * 用无头 Edge + CDP 截图巡检：node scripts/shoot.mjs
 * 前置：服务运行在 http://127.0.0.1:4173
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { LANE_SEED } from './shoot-lanes-seed.mjs';
// 直接开库是为了把刚才那场 AI 对 AI 的投票窗口提前关掉 ——
// 否则对局停在「投票中」，AIGC 榜还没有人（场次要等结算才入账）。
import { db } from '../lib/db.js';

const BASE = process.env.BASE || 'http://127.0.0.1:4173';
const EDGE = process.env.EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const THEME = process.env.THEME === 'light' ? 'light' : 'dark';
const LANG = process.env.LANG === 'en' ? 'en' : 'zh-CN';
// 目录名：dark / light / dark-en / light-en（中文默认不带后缀）
const OUT = path.join(process.cwd(), 'data', 'shots', LANG === 'en' ? `${THEME}-en` : THEME);
fs.mkdirSync(OUT, { recursive: true });

const errors = [];
const proc = spawn(
  EDGE,
  [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=9333', `--user-data-dir=${path.join(os.tmpdir(), 'gy-shot-' + Date.now())}`,
    '--hide-scrollbars', 'about:blank',
  ],
  { stdio: 'ignore' },
);

async function waitPort() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch('http://127.0.0.1:9333/json/version');
      if (r.ok) return true;
    } catch { /* retry */ }
    await sleep(250);
  }
  throw new Error('浏览器调试端口未就绪');
}

await waitPort();
const list = await fetch('http://127.0.0.1:9333/json/list').then((r) => r.json());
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
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    errors.push(`[exception] ${d.text} ${d.exception?.description || ''}`);
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push(`[console] ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

await send('Runtime.enable');
await send('Page.enable');

async function viewport(width, height, mobile = false) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
}

async function goto(url, wait = 1500) {
  await send('Page.navigate', { url });
  await sleep(wait);
}

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) errors.push(`[eval] ${r.exceptionDetails.text}`);
  return r.result?.value;
}

async function shot(name) {
  // 软失败检测：视图里的异常会被 render() 的 catch 吞掉、渲染成「加载失败」文案，
  // 不抛异常也进不了 console.error —— 只看控制台会漏掉一整类真问题。
  const softFail = await evaluate(
    `(() => { const el = document.querySelector('#app'); const t = el ? el.textContent : '';` +
      ` const m = t.match(/加载失败|Load failed|加载出错/i);` +
      ` return m ? m[0] : ''; })()`,
  );
  if (softFail) errors.push(`[soft-fail] ${name}: 页面渲染出「${softFail}」`);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  console.log('  ·', name);
}

const login = (username) =>
  evaluate(
    `fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'${username}',password:'guangyu2026'})}).then(r=>r.status)`,
  );

console.log(`截图巡检（主题：${THEME} / 语言：${LANG}）：`);
await viewport(1440, 980);
// 先按主题落一次 localStorage，后续整页刷新也能保持同一主题
await goto(BASE + '/?theme=' + THEME);
await evaluate(`localStorage.setItem('lumen-theme','${THEME}'); localStorage.setItem('lumen-lang','${LANG}')`);
await goto(BASE + '/');
await shot('01-feed');

const firstWork = await evaluate(`fetch('/api/works?limit=1').then(r=>r.json()).then(d=>d.items[0].id)`);
await goto(`${BASE}/#/w/${firstWork}`);
await shot('02-work-detail');

await goto(`${BASE}/#/events`);
await shot('03-events');

const firstEvent = await evaluate(`fetch('/api/events').then(r=>r.json()).then(d=>d.items[0].id)`);
await goto(`${BASE}/#/events/${firstEvent}`);
await shot('04-event-detail');

console.log('  登录为 lin');
console.log('  status:', await login('lin'));
await goto(`${BASE}/#/upload`);
await shot('05-upload');

// —— 视频与 AIGC 样例：造一段真能播的 webm + 两件 AI 作品 + 一场 AI 对 AI ——
// 造样例前先清掉 lin/zhou 之间进行中的对局 —— 演示数据里有一场，会挡住新建
db.prepare(
  "UPDATE battles SET status = 'voided', void_reason = '截图巡检准备' WHERE status IN ('pending','voting') AND (challenger_id IN (SELECT id FROM users WHERE username IN ('lin','zhou')) OR opponent_id IN (SELECT id FROM users WHERE username IN ('lin','zhou')))",
).run();

// 造视频与 AIGC 样例
console.log('  造视频 / AIGC 样例');
const laneSeed = await evaluate(LANE_SEED);
console.log('  样例:', JSON.stringify(laneSeed));

// 把投票窗口提前关掉，让这场对局立刻结算 —— AIGC 榜要有人才有东西可拍
if (laneSeed?.battleId) {
  db.prepare('UPDATE battles SET ends_at = ? WHERE id = ?').run(Date.now() - 1000, laneSeed.battleId);
  await evaluate(`fetch('/api/battles?scope=history').then(r=>r.json())`);
}

if (laneSeed?.videoId) {
  await goto(`${BASE}/#/?tab=video`);
  await shot('37-feed-video');
  await goto(`${BASE}/#/w/${laneSeed.videoId}`);
  await shot('39-video-detail');
}
if (laneSeed?.aiId) {
  await goto(`${BASE}/#/?tab=aigc`);
  await shot('38-feed-aigc');
  await goto(`${BASE}/#/w/${laneSeed.aiId}`);
  await shot('40-aigc-detail');
}
await goto(`${BASE}/#/ladder?lane=aigc`);
await shot('41-ladder-aigc');
await goto(`${BASE}/#/ladder?lane=real`);
await shot('42-ladder-real');
await goto(`${BASE}/#/arena?lane=aigc`);
await shot('43-arena-aigc');
// 发布页的视频模式 + AI 声明
await goto(`${BASE}/#/upload`);
await evaluate(`document.querySelector('[data-action="upload-media"][data-media="video"]')?.click()`);
await sleep(400);
await evaluate(`document.querySelector('#aiToggle')?.click()`);
await sleep(400);
await shot('44-upload-video-ai');
await evaluate(`document.querySelector('[data-action="upload-media"][data-media="photo"]')?.click()`);
await sleep(300);

await goto(`${BASE}/#/u/${await evaluate(`fetch('/api/me').then(r=>r.json()).then(d=>d.user.id)`)}`);
await shot('06-profile');

// 关注 / 策展合集
const otherId = await evaluate(`fetch('/api/users?q=chen').then(r=>r.json()).then(d=>d.items[0]?.id||0)`);
if (otherId) {
  await evaluate(`fetch('/api/users/${otherId}/follow',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})`);
  await goto(`${BASE}/#/u/${otherId}`);
  await shot('25-profile-other');
  // 拍完就取消关注：截图脚本不能给演示数据留下残留，
  // 否则端到端用例里「lin 没关注别人」的前提会被破坏
  await evaluate(`fetch('/api/users/${otherId}/unfollow',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})`);
}
const curationId = await evaluate(`(async () => {
  const list = (await fetch('/api/curations').then(r => r.json())).items || [];
  let c = list.find((x) => x.title === '胶片里的秋天');
  if (!c) {
    const res = await fetch('/api/curations', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '胶片里的秋天', description: '秋天里按下的每一次快门。', visibility: 'public' }),
    });
    c = (await res.json()).curation;
  }
  const mine = (await fetch('/api/curations/' + c.id).then(r => r.json()));
  if (!mine.curation.workIds.length) {
    const works = (await fetch('/api/me/works').then(r => r.json())).items || [];
    for (const w of works.slice(0, 3)) {
      await fetch('/api/curations/' + c.id + '/works', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workId: w.id }),
      });
    }
  }
  return c.id;
})()`);
await goto(`${BASE}/#/curations`);
await shot('26-curations');
if (curationId) {
  await goto(`${BASE}/#/curations/${curationId}`);
  await shot('27-curation-detail');
}

// 擂台 / 练习场
await goto(`${BASE}/#/arena`);
await shot('13-arena');
await evaluate(`document.querySelector('[data-action="challenge-new"]')?.click()`);
await sleep(900);
await shot('21-challenge-modal');
await evaluate(`document.querySelector('.modal-close')?.click()`);
await sleep(200);
const battleId = await evaluate(`fetch('/api/battles').then(r=>r.json()).then(d=>d.items[0]?.id || 0)`);
if (battleId) {
  await goto(`${BASE}/#/arena/${battleId}`);
  await shot('14-battle');
}
await goto(`${BASE}/#/ladder`);
await shot('15-ladder');
await goto(`${BASE}/#/briefs`);
await shot('35-briefs');
const briefId = await evaluate(`fetch('/api/briefs').then(r=>r.json()).then(d=>d.items[0]?.id || 0)`);
if (briefId) {
  await goto(`${BASE}/#/briefs/${briefId}`);
  await shot('36-brief-detail');
}
await goto(`${BASE}/#/rewards`);
await shot('16-rewards');
await goto(`${BASE}/#/?mode=practice`);
await shot('17-practice-feed');
const practiceId = await evaluate(`fetch('/api/works?kind=practice&limit=1').then(r=>r.json()).then(d=>d.items[0]?.id || 0)`);
if (practiceId) {
  await goto(`${BASE}/#/w/${practiceId}`);
  await shot('18-practice-detail');
}

await viewport(390, 844, true);
await goto(`${BASE}/#/`);
await shot('07-feed-mobile');
await goto(`${BASE}/#/arena`);
await shot('19-arena-mobile');
await goto(`${BASE}/#/events`);
await shot('08-events-mobile');

await viewport(1440, 980);
await evaluate(`fetch('/api/auth/logout',{method:'POST'})`);
console.log('  登录为 admin');
console.log('  status:', await login('admin'));

// 协议三件套（应用内页面，用户必须能看到）
await goto(`${BASE}/#/legal/terms`);
await shot('29-legal-terms');
await goto(`${BASE}/#/legal/privacy`);
await shot('30-legal-privacy');
await goto(`${BASE}/#/legal/community`);
await shot('31-legal-community');

await goto(`${BASE}/#/admin/overview`);
await shot('09-admin-overview');
await goto(`${BASE}/#/admin/lexicon`);
await shot('10-admin-lexicon');
await goto(`${BASE}/#/admin/events`);
await shot('11-admin-events');
await goto(`${BASE}/#/admin/works`);
await shot('12-admin-works');
await goto(`${BASE}/#/admin/rewards`);
await shot('20-admin-rewards');
await goto(`${BASE}/#/admin/storage`);
await shot('22-admin-storage');
await goto(`${BASE}/#/messages`);
await shot('23-messages');
await goto(`${BASE}/#/notifications`);
await shot('24-notifications');
await goto(`${BASE}/#/admin/realname`);
await shot('28-admin-realname');
await goto(`${BASE}/#/admin/review`);
await shot('32-admin-review');
await goto(`${BASE}/#/admin/risk`);
await shot('34-admin-risk');

// 账号安全区（改密码 / 注销入口在编辑资料弹窗里，这里拍弹窗）
await goto(`${BASE}/#/u/${await evaluate(`fetch('/api/me').then(r=>r.json()).then(d=>d.user.id)`)}`);
await evaluate(`document.querySelector('[data-action="edit-profile"]')?.click()`);
await sleep(900);
await shot('33-account-security');
await evaluate(`document.querySelector('.modal-close')?.click()`);
await sleep(300);

ws.close();
proc.kill();
await sleep(400);

if (errors.length) {
  console.log('\n前端错误：');
  for (const e of [...new Set(errors)]) console.log('  ✗ ' + e);
  process.exitCode = 1;
} else {
  console.log('\n没有捕获到前端错误 ✓');
}
console.log('输出目录：', OUT, '（主题：' + THEME + '）');
