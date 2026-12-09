/**
 * 管理员登录入口
 * ---------------------------------------------------------------
 * 为什么单独一个入口：
 * - 管理员账号是**预置**的（scripts/ensure-admin.mjs），不是注册出来的。
 *   注册接口已不再把「第一个注册的人」变成管理员 —— 否则谁抢先注册谁就拿到了后台。
 * - 管理员用**手机号 + 密码**登录（普通用户用用户名），
 *   免去记用户名，登录名就是那串号码。
 *
 * 安全姿态：
 * - 只认 role='admin' 且 status='active' 的账号
 * - 失败文案统一（「账号或密码不正确」），不泄露手机号是否已登记
 * - 双维度限流：按 IP 与按手机号分别计数
 * - 自适应验证码：同一出口连续失败到阈值后要验证码（复用普通登录那套）
 * - 每次成功与失败都写结构化日志（logInfo），后台可查
 *
 * 关于短信二次验证：管理员走这个入口时**不要求**短信验证码。
 * 本机短信通道是 local（验证码写日志、后台可见），2FA 在这里形同虚设，
 * 反而会挡住「方便管理」这件事。配了真实短信通道之后，
 * 见 scripts/ensure-admin.mjs --verify 的说明。
 */
import {
  HttpError,
  db,
  failures,
  issueSession,
  limiter,
  logInfo,
  maskPhone,
  publicUser,
  requireCaptcha,
  users,
  verifyPassword,
} from './shared.js';

export function register(add) {
  add('POST', '/api/auth/admin-login', async (ctx) => {
    const phone = String(ctx.body.phone || '').trim();
    const password = String(ctx.body.password || '');

    if (!phone || !password) throw new HttpError(400, '请填写手机号与密码');

    // 双维度限流：出口 IP 与被尝试的手机号分别计数
    if (!limiter(`adminlogin-ip:${ctx.ip}`, 20, 10 * 60 * 1000)) {
      throw new HttpError(429, '尝试次数过多，请 10 分钟后再试');
    }
    if (!limiter(`adminlogin-phone:${phone.slice(0, 20)}`, 10, 10 * 60 * 1000)) {
      throw new HttpError(429, '该账号尝试次数过多，请 10 分钟后再试');
    }

    // 自适应验证码：连续失败到阈值后才要
    requireCaptcha(ctx, failures.needsCaptcha({ username: phone, ip: ctx.ip }));

    const row = db
      .prepare("SELECT * FROM users WHERE phone = ? AND phone <> '' AND role = 'admin' AND status = 'active'")
      .get(phone);

    const ok = !!row && verifyPassword(password, row.password_hash);
    if (!ok) {
      failures.bump('user', phone.toLowerCase());
      failures.bump('ip', failures.ipTarget(ctx.ip));
      const need = failures.needsCaptcha({ username: phone, ip: ctx.ip });
      logInfo('admin_login_failed', { phone: maskPhone(phone), ip: ctx.ip });
      // 文案与「账号不存在」时完全一致：不能用来探测谁的管理员账号
      throw new HttpError(401, '账号或密码不正确', need ? { needCaptcha: true } : {});
    }

    failures.onLoginSuccess({ username: phone, ip: ctx.ip });
    issueSession(ctx.res, row.id, ctx.req);
    logInfo('admin_login', { userId: row.id, phone: maskPhone(phone), ip: ctx.ip });
    return { user: publicUser(row), admin: true };
  }, { limit: 8 * 1024 });

  // 管理员登录态自检：前端用它判断要不要显示「进入后台」
  add('GET', '/api/auth/admin-me', async (ctx) => {
    if (!ctx.user || ctx.user.role !== 'admin') return { admin: false };
    return { admin: true, user: publicUser(users.byId(ctx.user.id)) };
  }, { body: false });
}
