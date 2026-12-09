/**
 * 公网地址端到端验收
 * ---------------------------------------------------------------------------
 * node scripts/check-public.mjs <地址> [--log <路径>]
 *
 * 之前这个脚本踩过两个坑（都导致后台任务失败）：
 *
 *   ① 超时 240 秒 —— 检查 EXE 时用的是普通 GET，
 *      把整个 120MB 拉了一遍。现在一律用 Range 只取前几个字节。
 *   ② ResponseContentLengthMismatchError —— 拉 120MB 时连接被掐断，
 *      收到的字节数对不上 content-length。
 *      根因同上；现在读够就立刻 abort，不再把整个响应读完。
 *
 * 另外每个请求都带超时，不会再挂死。
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const BASE = args.find((a) => !a.startsWith('--'));
if (!BASE) {
  console.error('用法：node scripts/check-public.mjs <地址> [--log <路径>]');
  process.exit(1);
}
const logIdx = args.indexOf('--log');
const LOG = logIdx >= 0 && args[logIdx + 1] ? args[logIdx + 1] : null;

let bad = 0;
const lines = [];
function say(line) {
  console.log(line);
  lines.push(line);
}
const ok = (cond, label, extra = '') => {
  if (cond) say(`  ✓ ${label}`);
  else {
    bad++;
    say(`  ✗ ${label}${extra ? ' — ' + extra : ''}`);
  }
};

/** 带超时的请求 */
async function req(p, init = {}, timeoutMs = 15000) {
  const res = await fetch(BASE + p, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  return res;
}

/**
 * 只取前 n 个字节。
 * 关键：用 Range + 读到就 abort —— 绝不能把 120MB 的响应整个读完。
 */
async function peekBytes(p, n = 4, timeoutMs = 20000) {
  const res = await req(p, { headers: { Range: `bytes=0-${n - 1}` } }, timeoutMs);
  const reader = res.body?.getReader();
  let buf = Buffer.alloc(0);
  if (reader) {
    try {
      const { value, done } = await reader.read();
      if (!done && value) buf = Buffer.from(value);
      // 读够就停 —— 不把整个响应消费掉
      await reader.cancel().catch(() => {});
    } catch {
      /* 取消时的异常无所谓 */
    }
  }
  return { status: res.status, buf, headers: res.headers };
}

say(`地址: ${BASE}\n`);

/* 1. 产品页 */
{
  const res = await req('/');
  const html = await res.text();
  ok(res.status === 200, '首页 200');
  ok(html.includes('光屿'), '首页是光屿的页面', `长度 ${html.length}`);
  // 要查的是头**是否存在**，不是拿值去匹配头名
  ok(res.headers.has('content-security-policy'), 'CSP 头在');
}

/* 2. 健康检查 */
{
  const res = await req('/api/health');
  const j = await res.json();
  ok(res.status === 200 && j.status === 'ok', '健康检查', JSON.stringify(j));
}

/* 3. 作品流（公开可读） */
{
  const res = await req('/api/works?limit=5');
  const j = await res.json();
  ok(res.status === 200 && Array.isArray(j.items), '作品列表可读', `${j.items?.length} 件`);
}

/* 4. 视频原片要走 Range（隧道/CDN 会不会改写） */
{
  const list = await req('/api/works?media=video&limit=1');
  const j = await list.json();
  const v = j.items?.[0];
  if (v?.videoUrl) {
    const { status, buf } = await peekBytes(v.videoUrl, 100);
    ok(status === 206, '视频 Range 返回 206', `实际 ${status}`);
    ok(buf.length > 0, '视频分段有内容', `${buf.length} 字节`);
  } else {
    say('  – 没有视频作品，跳过 Range 检查');
  }
}

/* 5. 下载页 */
{
  const res = await req('/downloads/');
  const html = await res.text();
  ok(res.status === 200, '下载页可访问');
  ok(/\.apk/i.test(html), '下载页里有 APK');
  ok(/\.exe/i.test(html), '下载页里有 EXE');
}

/* 6. APK —— Range 取头几个字节，不下载整个文件 */
{
  const name = '光屿Lumen-server-2.6.0.apk';
  const { status, buf, headers } = await peekBytes(`/downloads/${encodeURIComponent(name)}`, 4);
  ok(status === 206, 'APK 支持分段下载', `实际 ${status}`);
  ok(buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b, 'APK 是合法 zip（PK 头）', buf.subarray(0, 4).toString('hex'));
  ok(headers.get('content-type')?.includes('android.package-archive'), 'APK 的 content-type 正确', headers.get('content-type') || '');
}

/* 7. EXE —— 同样只取头几个字节（这是之前把后台任务拖到超时的元凶） */
{
  const name = '光屿Lumen-Setup-2.6.0.exe';
  const { status, buf } = await peekBytes(`/downloads/${encodeURIComponent(name)}`, 2, 25000);
  ok(status === 206, 'EXE 支持分段下载', `实际 ${status}`);
  ok(buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a, 'EXE 是合法 PE（MZ 头）', buf.subarray(0, 2).toString('hex'));
}

/* 8. 登录（公网下 cookie 要能活，且要带 Secure） */
{
  const res = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'lin', password: 'guangyu2026' }),
  });
  const sc = res.headers.getSetCookie?.() || [];
  const cookie = sc.map((c) => c.split(';')[0]).join('; ');
  ok(res.status === 200, '登录成功');
  ok(sc.some((c) => /Secure/i.test(c)), '公网下 cookie 带 Secure', sc.join(' | ').slice(0, 90));
  const me = await req('/api/me', { headers: { cookie } });
  const j = await me.json();
  ok(!!j.user, '带 cookie 能取到用户');
}

/* 9. 静态资源 */
{
  const css = await req('/css/app.css');
  ok(css.status === 200, 'CSS 可访问');
  const js = await req('/js/app.js');
  ok(js.status === 200, 'JS 可访问');
}

say(bad ? `\n${bad} 项不通过` : '\n公网地址全部通过');

if (LOG) {
  // 每次跑写自己的文件 —— 共用一个固定日志会被并发跑互相锁住
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.writeFileSync(LOG, lines.join('\n') + '\n', 'utf8');
  say(`日志: ${LOG}`);
}
process.exit(bad ? 1 : 0);
