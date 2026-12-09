// check-proxy-ip.mjs —— 校验「反代场景下客户端 IP 是否取对」。
//
// 背景：走反代（Nginx/Caddy）或隧道（Cloudflare Tunnel/frp）时，
// req.socket.remoteAddress 变成代理自己的地址 —— 全站请求被算成同一个 IP，
// 限流、验证码计数、反作弊聚集检测会一起误伤。
// 因此有 GUANGYU_TRUST_PROXY=1 这个开关，这里把两种模式都跑一遍。
//
// 用法：node scripts/check-proxy-ip.mjs
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.join(import.meta.dirname, '..');
const SERVER_URL = pathToFileURL(path.join(ROOT, 'server.js')).href;

async function probe(env) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { clientIp } = await import(${JSON.stringify(SERVER_URL)});
    const mk = (headers) => ({ socket: { remoteAddress: '::ffff:10.0.0.9' }, headers });
    const cases = {
      直连: clientIp(mk({})),
      'X-Forwarded-For': clientIp(mk({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })),
      'CF-Connecting-IP': clientIp(mk({ 'cf-connecting-ip': '198.51.100.22' })),
      'X-Real-IP': clientIp(mk({ 'x-real-ip': '192.0.2.55' })),
      伪造垃圾值: clientIp(mk({ 'x-forwarded-for': 'not-an-ip' })),
      多级链: clientIp(mk({ 'x-forwarded-for': '203.0.113.9, 70.41.3.18, 10.0.0.1' })),
    };
    console.log(JSON.stringify(cases));
    process.exit(0);
  `], {
    env: { ...process.env, ...env, PORT: '0', HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => { out += c; });
  let err = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => { err += c; });
  const code = await new Promise((r) => child.on('exit', r));
  if (code !== 0) throw new Error(`子进程退出码 ${code}\n${err.slice(-800)}`);
  const line = out.trim().split('\n').pop();
  return JSON.parse(line);
}

let failed = 0;
function check(label, actual, expected) {
  const ok = actual === expected;
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${label} → ${actual}${ok ? '' : `（期望 ${expected}）`}`);
}

console.log('=== 默认：不信任代理头 ===');
const off = await probe({ GUANGYU_TRUST_PROXY: '0' });
check('直连取 socket 地址', off['直连'], '::ffff:10.0.0.9');
check('忽略 X-Forwarded-For', off['X-Forwarded-For'], '::ffff:10.0.0.9');
check('忽略 CF-Connecting-IP', off['CF-Connecting-IP'], '::ffff:10.0.0.9');

console.log('\n=== 开启：GUANGYU_TRUST_PROXY=1 ===');
const on = await probe({ GUANGYU_TRUST_PROXY: '1' });
check('直连仍取 socket 地址', on['直连'], '::ffff:10.0.0.9');
check('XFF 取第一段', on['X-Forwarded-For'], '203.0.113.7');
check('CF-Connecting-IP 优先', on['CF-Connecting-IP'], '198.51.100.22');
check('X-Real-IP 兜底', on['X-Real-IP'], '192.0.2.55');
check('非法值退回 socket', on['伪造垃圾值'], '::ffff:10.0.0.9');
check('多级链取最外层客户端', on['多级链'], '203.0.113.9');

console.log(failed ? `\n结果：${failed} 项不符` : '\n结果：全部通过');
process.exit(failed ? 1 : 0);
