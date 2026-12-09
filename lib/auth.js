import crypto from 'node:crypto';
import { sessions, users } from './db.js';
import { parseCookies } from './util.js';

const COOKIE_NAME = 'gy_session';
const SESSION_TTL = 30 * 24 * 3600 * 1000;

const COLORS = ['#c9a227', '#e2603f', '#5f8f7a', '#7a6bb5', '#c76b8e', '#4f7fa8', '#b8874b', '#6f8f3f'];

export function pickColor(seed) {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `s1$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [tag, saltHex, hashHex] = String(stored).split('$');
    if (tag !== 's1' || !saltHex || !hashHex) return false;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length, { N: 16384, r: 8, p: 1 });
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/**
 * 判断这次请求实际是不是走 https。
 *
 * 为什么不能只看环境变量：
 * 同一台机器可能同时对外提供两种入口 —— 局域网 http（手机同一 WiFi 直连）
 * 和公网 https（Cloudflare 隧道 / 反代）。如果按环境变量一刀切设 Secure，
 * 那么 http 那条路上的浏览器会**拒收** Secure cookie，登录就登不进去。
 *
 * 所以按「这次请求的实际协议」判定：
 *   反代/隧道 → X-Forwarded-Proto（cloudflared、Caddy 都会带）
 *   直连      → socket.encrypted
 *   都拿不到  → 退回环境变量（老行为）
 */
export function isHttpsRequest(req) {
  if (req) {
    const proto = String(req.headers?.['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (proto) return proto === 'https';
    if (req.socket?.encrypted) return true;
  }
  return process.env.GUANGYU_SECURE_COOKIE === '1';
}

export function issueSession(res, userId, req = null) {
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.create({ token, userId, ttlMs: SESSION_TTL });
  const cookie = [
    `${COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL / 1000)}`,
  ];
  if (isHttpsRequest(req)) cookie.push('Secure');
  res.setHeader('Set-Cookie', cookie.join('; '));
  return token;
}

export function clearSession(req, res) {
  const token = parseCookies(req.headers.cookie || '')[COOKIE_NAME];
  if (token) sessions.destroy(token);
  const cookie = [`${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`];
  if (isHttpsRequest(req)) cookie.push('Secure');
  res.setHeader('Set-Cookie', cookie.join('; '));
}

export function currentUser(req) {
  const token = parseCookies(req.headers.cookie || '')[COOKIE_NAME];
  if (!token) return null;
  const row = sessions.find(token);
  if (!row) return null;
  if (row.status === 'banned' || row.status === 'deleted') return null;
  return row;
}

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    avatarColor: u.avatar_color,
    bio: u.bio,
    role: u.role,
    status: u.status,
    createdAt: u.created_at,
    rating: u.rating ?? 1000,
    points: u.points ?? 0,
    wins: u.wins ?? 0,
    losses: u.losses ?? 0,
    battleCount: u.battle_count ?? 0,
  };
}

export const validators = {
  username(v) {
    const s = String(v || '').trim();
    if (!/^[\p{Script=Han}A-Za-z0-9_]{2,20}$/u.test(s)) {
      return { ok: false, message: '用户名需为 2-20 位中文、字母、数字或下划线' };
    }
    return { ok: true, value: s };
  },
  password(v) {
    const s = String(v || '');
    if (s.length < 8 || s.length > 72) return { ok: false, message: '密码需为 8-72 位' };
    return { ok: true, value: s };
  },
};
