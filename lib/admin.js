/**
 * 管理员预置（启动时）
 * ---------------------------------------------------------------
 * 目的：**全新安装也要有管理员**，不依赖手工跑脚本。
 *
 * 触发条件：环境变量同时给了
 *   GUANGYU_ADMIN_PHONE      管理员手机号（登录名）
 *   GUANGYU_ADMIN_PASSWORD   管理员口令
 *
 * 行为（幂等）：
 * - 该手机号已有账号 → 升为管理员并重置口令（不新建重复账号）
 * - 没有 → 新建
 * - 每次启动都会跑，所以口令改了环境变量重启即生效
 *
 * 口令明文只从环境变量读，**不写日志、不进数据库**（库里只存 hash）。
 * 没设这两个变量就什么都不做 —— 这就是普通的用户自建站点。
 */
import { db, users } from './db.js';
import { hashPassword, pickColor } from './auth.js';

export function ensureProvisionedAdmin() {
  const phone = String(process.env.GUANGYU_ADMIN_PHONE || '').trim();
  const password = String(process.env.GUANGYU_ADMIN_PASSWORD || '');
  if (!phone || !password) return null;
  if (!/^1\d{10}$/.test(phone)) {
    console.warn('[admin] GUANGYU_ADMIN_PHONE 格式不对（应为 11 位、1 开头），已跳过');
    return null;
  }
  if (password.length < 8) {
    console.warn('[admin] GUANGYU_ADMIN_PASSWORD 至少 8 位，已跳过');
    return null;
  }

  const hash = hashPassword(password);
  const existing = db
    .prepare("SELECT * FROM users WHERE phone = ? AND phone <> ''")
    .get(phone) || db.prepare('SELECT * FROM users WHERE username = ?').get(phone);

  let id;
  if (existing) {
    db.prepare("UPDATE users SET password_hash = ?, role = 'admin', status = 'active' WHERE id = ?")
      .run(hash, existing.id);
    id = existing.id;
  } else {
    let username = phone;
    if (users.byUsername(username)) username = `admin_${phone.slice(-4)}`;
    id = users.create({
      username,
      passwordHash: hash,
      displayName: '管理员',
      avatarColor: pickColor(username),
    });
  }
  users.setRole(id, 'admin');
  users.setPhone(id, phone);
  users.setStatus(id, 'active');
  // 不打印手机号与口令，只说做了什么
  console.log('[admin] 管理员账号已就绪（登录名 = 环境变量里的手机号）');
  return id;
}
