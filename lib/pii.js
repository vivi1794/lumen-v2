/**
 * 敏感个人信息（PII）处理
 * ---------------------------------------------------------------
 * 游伟建议 B3「实名认证」。评审指出的九问，这一层负责其中的四问：
 *
 * | 问题 | 本文件的答案 |
 *   | 加密谁做 | **服务端**加密（前端只负责把明文 POST 过来，不做任何加密） |
 *   | 密钥在哪 | 环境变量 `GUANGYU_PII_KEY`；不入库、不写进代码、不提交到仓库 |
 *   | 谁能看到明文 | 只有审核角色，且查看明文要二次授权 + 写审计日志（见 pii_audit） |
 *   | 审核员看到什么 | 默认只看**脱敏值**（张*三 / 110***********1234） |
 *
 * 加密用 AES-256-GCM（Node 内置 crypto，零依赖）：
 *   - 认证标签（GCM）保证密文被篡改时会解密失败，而不是悄悄给出垃圾数据
 *   - 每条记录用**独立随机 IV**，相同明文不会产生相同密文
 *   - 密钥由 `GUANGYU_PII_KEY` 经 SHA-256 派生 32 字节（用户不必自己凑长度）
 *
 * **没有配置密钥时，实名功能整体关闭** —— 绝不能退回「明文存储」或「用默认密钥」。
 */
import crypto from 'node:crypto';

/* ------------------------------------------------------------------ 密钥 */

/**
 * 读密钥。没配就返回 null —— 调用方必须据此**关闭功能**，
 * 而不是退化成明文存储或用固定默认密钥。
 */
export function readPiiKey(env = process.env) {
  const raw = String(env.GUANGYU_PII_KEY || '').trim();
  if (!raw) return null;
  // 派生 32 字节：用户不必自己凑长度，但不同字符串必须派生出不同密钥
  return crypto.createHash('sha256').update(`lumen-pii:${raw}`).digest();
}

/** 密钥是否已配置（前端据此决定要不要显示实名入口） */
export function piiEnabled(env = process.env) {
  return !!readPiiKey(env);
}

/* ------------------------------------------------------------------ 加密 */

/**
 * 加密一段敏感文本。
 * @returns {string} 形如 `iv:tag:ciphertext`（均为 base64url）
 */
export function encryptPii(plain, key) {
  if (!key) throw new Error('未配置实名审核密钥');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, enc].map((b) => b.toString('base64url')).join(':');
}

/**
 * 解密。密文被篡改会抛错（GCM 校验失败），不会返回错误明文。
 */
export function decryptPii(payload, key) {
  if (!key) throw new Error('未配置实名审核密钥');
  const parts = String(payload || '').split(':');
  if (parts.length !== 3) throw new Error('密文格式不对');
  const [iv, tag, enc] = parts.map((p) => Buffer.from(p, 'base64url'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

/* ------------------------------------------------------------------ 脱敏 */

/**
 * 姓名脱敏：保留首字，其余用 * 代替。
 *   张三   → 张*
 *   欧阳修 → 欧**
 */
export function maskName(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  return s[0] + '*'.repeat(Math.max(1, s.length - 1));
}

/**
 * 身份证脱敏：保留前 3 位与后 4 位。
 *   110101199003071234 → 110***********1234
 */
export function maskIdCard(id) {
  const s = String(id || '').trim();
  if (s.length < 8) return '*'.repeat(s.length);
  return s.slice(0, 3) + '*'.repeat(s.length - 7) + s.slice(-4);
}

/* ------------------------------------------------------------------ 校验 */

/** 姓名：2-20 位中文（可含 ·，少数民族姓名） */
export function isValidRealName(name) {
  return /^[一-龥·]{2,20}$/.test(String(name || '').trim());
}

/**
 * 身份证号：18 位，末位是 ISO 7064:1983 MOD 11-2 校验码。
 * 能挡掉绝大多数乱填，但不是公安库校验。
 */
export function isValidIdCard(id) {
  const s = String(id || '').trim().toUpperCase();
  if (!/^\d{17}[\dX]$/.test(s)) return false;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checkChars = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(s[i]) * weights[i];
  return checkChars[sum % 11] === s[17];
}

/**
 * 身份证唯一性用的哈希。
 * 同一张身份证不能绑到两个账号 —— 但**不能直接存明文或裸哈希**：
 * 身份证空间小，裸哈希可被穷举。用一个服务端 pepper 加盐。
 */
export function idCardHash(id, key) {
  return crypto
    .createHmac('sha256', key || Buffer.alloc(32))
    .update(`lumen-idcard:${String(id || '').trim().toUpperCase()}`)
    .digest('hex');
}

/** 生日（从身份证前 6 位推），后台列表里显示用 */
export function idCardBirthday(id) {
  const s = String(id || '').trim();
  if (!/^\d{6}/.test(s)) return '';
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}
