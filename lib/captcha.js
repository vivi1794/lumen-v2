/**
 * 图形验证码（零依赖自实现）
 * ---------------------------------------------------------------
 * 游伟建议 B4「还有图形验证码登录」。评审结论：它**不需要任何外部凭据**，
 * 不该被短信服务的选型拖住，可以自己实现。
 *
 * ## 为什么不用 SVG <text>
 * 最常见的「零依赖 SVG 验证码」是把字符写进 `<text>` 元素。
 * 那等于把答案明文交给客户端 —— 脚本用一句正则就能读出来，挡不住任何自动化。
 *
 * 所以这里用 **5×7 点阵字库**：每个字符是 7 行 × 5 列的位图，
 * 渲染时把每个「亮」的像素画成一个带抖动的矢量方块。
 * 生成的 SVG 里**没有任何文本节点**，答案只以像素形式存在 ——
 * 脚本想拿到答案只能去做图像识别。
 *
 * ## 分层防护
 * 验证码**不是**唯一的防线，它只是把「暴力撞库」的门槛抬高一点。
 * 真正的兜底仍然是现有的登录限流（20 次 / 10 分钟）。
 * 因此采用**自适应触发**：平时不打扰正常用户，
 * 只有在同一账号 / 同一 IP 连续失败到阈值后才要求验证码。
 */
import crypto from 'node:crypto';
import { db, transaction } from './db.js';
import { HttpError } from './util.js';

/* ------------------------------------------------------------------ 字库 */

/**
 * 5×7 点阵字库。每行 5 位，最高位在左。
 * 写成 7 个十六进制字节（每字节 5 位有效），读起来比二进制直观。
 */
const FONT = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
};

/**
 * 生成用的字符集：去掉易混淆的字符（0/O、1/I、2/Z、5/S、8/B），
 * 人眼不用分辨它们，穷举空间也够大（25 个字符）。
 */
const ALPHABET = '34679ACDEFGHJKMNPQRTUVWXY';

const CODE_LEN = 4;
const CELL = 7;
const GAP = 1;
const CHAR_GAP = 13;
const WIDTH = 210;
const HEIGHT = 64;
const TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;
/** 同一账号连续失败多少次后开始要验证码 */
export const CAPTCHA_THRESHOLD = 3;
/** 同一 IP 连续失败多少次后开始要验证码（比账号维度宽松，照顾共用出口的用户） */
export const CAPTCHA_IP_THRESHOLD = 8;
/** 同一 IP 注册多少个账号后开始要验证码 */
export const CAPTCHA_REG_THRESHOLD = 3;

/* ------------------------------------------------------------------ 渲染 */

const rand = (n) => crypto.randomInt(n);
const randFloat = (n) => (crypto.randomInt(10_000) / 10_000) * n;

/** 渲染一个字符为若干矩形（带抖动） */
function glyphRects(ch, originX, originY) {
  const rows = FONT[ch];
  if (!rows) return '';
  const rot = (randFloat(14) - 7).toFixed(2);
  const dy = (randFloat(6) - 3).toFixed(2);
  const cw = CELL * 5 + GAP * 4;
  const chH = CELL * 7 + GAP * 6;
  // 以字符中心做旋转
  const cx = originX + cw / 2;
  const cy = originY + chH / 2;
  const parts = [];
  for (let r = 0; r < 7; r++) {
    const bits = rows[r];
    for (let c = 0; c < 5; c++) {
      if (!(bits & (1 << (4 - c)))) continue;
      const jx = randFloat(1.6) - 0.8;
      const jy = randFloat(1.6) - 0.8;
      const x = originX + c * (CELL + GAP) + jx;
      const y = originY + r * (CELL + GAP) + jy;
      parts.push(
        `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${CELL}" height="${CELL}" rx="1.5" fill="currentColor"/>`,
      );
    }
  }
  return `<g transform="rotate(${rot} ${cx} ${cy}) translate(0 ${dy})">${parts.join('')}</g>`;
}

/**
 * 把验证码渲染成 SVG。
 * 输出里**没有任何文本节点**——答案只以像素方块存在。
 */
export function renderCaptchaSvg(code) {
  const bg = `hsl(${rand(40) + 200} ${rand(20) + 8}% ${rand(10) + 8}%)`;
  const ink = `hsl(${rand(30) + 25} ${rand(50) + 30}% ${rand(20) + 62}%)`;
  const noise = `hsl(${rand(40) + 190} ${rand(30) + 10}% ${rand(30) + 45}%)`;

  const glyphs = [];
  const cw = CELL * 5 + GAP * 4;
  let x = Math.round((WIDTH - (cw * CODE_LEN + CHAR_GAP * (CODE_LEN - 1))) / 2);
  for (const ch of code) {
    glyphs.push(glyphRects(ch, x, 8 + (randFloat(6) - 3)));
    x += cw + CHAR_GAP;
  }

  // 干扰线：几条穿过画面的曲线
  const lines = [];
  for (let i = 0; i < 3; i++) {
    const y1 = randFloat(HEIGHT);
    const y2 = randFloat(HEIGHT);
    const c1 = randFloat(WIDTH);
    const c2 = randFloat(WIDTH);
    lines.push(
      `<path d="M0 ${y1.toFixed(1)} C ${c1.toFixed(1)} ${(randFloat(HEIGHT)).toFixed(1)}, ${c2.toFixed(1)} ${(randFloat(HEIGHT)).toFixed(1)}, ${WIDTH} ${y2.toFixed(1)}" fill="none" stroke="${noise}" stroke-width="1.4" opacity="0.55"/>`,
    );
  }
  // 噪点
  const dots = [];
  for (let i = 0; i < 46; i++) {
    dots.push(
      `<circle cx="${randFloat(WIDTH).toFixed(1)}" cy="${randFloat(HEIGHT).toFixed(1)}" r="${(randFloat(1.5) + 0.4).toFixed(2)}" fill="${noise}" opacity="0.5"/>`,
    );
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="captcha">` +
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="${bg}"/>` +
    `<g color="${ink}">${glyphs.join('')}</g>` +
    lines.join('') +
    dots.join('') +
    `</svg>`
  );
}

/* ------------------------------------------------------------------ 存储 */

const hashCode = (code) => crypto.createHash('sha256').update(String(code).trim().toUpperCase()).digest('hex');

/** 生成一张验证码。返回 id 与可直接放进 <img src> 的 data URL */
export function createCaptcha() {
  let code = '';
  for (let i = 0; i < CODE_LEN; i++) code += ALPHABET[rand(ALPHABET.length)];
  const id = crypto.randomBytes(12).toString('hex');
  const now = Date.now();
  db.prepare(
    'INSERT INTO captchas (id, code_hash, created_at, expires_at, attempts, used_at) VALUES (?, ?, ?, ?, 0, 0)',
  ).run(id, hashCode(code), now, now + TTL_MS);
  // 顺手清掉过期的旧验证码
  db.prepare('DELETE FROM captchas WHERE expires_at < ?').run(now);
  const svg = renderCaptchaSvg(code);
  return { id, svg: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` };
}

/**
 * 校验验证码。成功即作废（一次性）。
 * @returns {{ok:boolean, reason?:string}}
 */
export function verifyCaptcha(id, code) {
  if (!id || !code) return { ok: false, reason: 'missing' };
  const row = db.prepare('SELECT * FROM captchas WHERE id = ?').get(String(id));
  if (!row) return { ok: false, reason: 'unknown' };
  if (row.used_at) return { ok: false, reason: 'used' };
  if (row.expires_at < Date.now()) return { ok: false, reason: 'expired' };
  if (row.attempts >= MAX_ATTEMPTS) return { ok: false, reason: 'too_many' };

  const a = Buffer.from(hashCode(code), 'hex');
  const b = Buffer.from(row.code_hash, 'hex');
  const match = a.length === b.length && crypto.timingSafeEqual(a, b);

  if (match) {
    db.prepare('UPDATE captchas SET used_at = ? WHERE id = ?').run(Date.now(), id);
    return { ok: true };
  }
  db.prepare('UPDATE captchas SET attempts = attempts + 1 WHERE id = ?').run(id);
  return { ok: false, reason: 'mismatch' };
}

/** 服务端主动作废一张验证码（登录失败后换一张） */
export function invalidateCaptcha(id) {
  if (!id) return;
  db.prepare('UPDATE captchas SET used_at = ? WHERE id = ?').run(Date.now(), String(id));
}

/* ------------------------------------------------------------------ 失败计数 */

/** IP 不落库：存哈希。加固定盐是为了别让 IPv4 空间被直接遍历 */
const ipTarget = (ip) => crypto.createHash('sha256').update(`lumen-auth:${ip}`).digest('hex').slice(0, 32);

export const failures = {
  bump(scope, target) {
    if (!target) return 0;
    db.prepare(
      `INSERT INTO auth_failures (scope, target, count, updated_at) VALUES (?, ?, 1, ?)
       ON CONFLICT(scope, target) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`,
    ).run(scope, target, Date.now());
    return this.count(scope, target);
  },
  count(scope, target) {
    if (!target) return 0;
    const r = db.prepare('SELECT count FROM auth_failures WHERE scope = ? AND target = ?').get(scope, target);
    return r ? r.count : 0;
  },
  reset(scope, target) {
    if (!target) return;
    db.prepare('DELETE FROM auth_failures WHERE scope = ? AND target = ?').run(scope, target);
  },
  /**
   * 登录是否需要验证码。两个维度：
   * - user：该账号失败次数（针对一个账号的撞库）
   * - ip ：该出口的失败次数（针对「用户名枚举 + 换号重试」）
   *
   * IP 维度的阈值比账号维度宽松，而且**一次成功登录就会复位** ——
   * 办公室 / 家庭共用一个出口时，别人的误操作不会把所有人挡住。
   */
  needsCaptcha({ username, ip }) {
    const byUser = this.count('user', String(username || '').trim().toLowerCase());
    const byIp = this.count('ip', ipTarget(ip));
    return byUser >= CAPTCHA_THRESHOLD || byIp >= CAPTCHA_IP_THRESHOLD;
  },
  /** 注册是否需要验证码：这个 IP 已经注册过几个账号 */
  registerNeedsCaptcha({ ip }) {
    return this.count('reg', ipTarget(ip)) >= CAPTCHA_REG_THRESHOLD;
  },
  /** 登录成功后调用：账号维度与 IP 维度都复位 */
  onLoginSuccess({ username, ip }) {
    this.reset('user', String(username || '').trim().toLowerCase());
    this.reset('ip', ipTarget(ip));
  },
  /** 注册成功后调用：这个 IP 的注册计数 +1 */
  onRegisterSuccess({ ip }) {
    this.bump('reg', ipTarget(ip));
  },
  ipTarget,
};
