/**
 * 短信服务（可插拔）
 * ---------------------------------------------------------------
 * 游伟建议 B1「账号密码增加手机短信验证之类的」+ B2「找回密码」。
 *
 * ## 为什么是可插拔的
 * 短信是**唯一必须依赖外部服务**的一项（对象存储可以不配、支付可以不做）。
 * 如果硬绑某一家 SDK，项目就会从「零依赖、开箱即跑」变成「不配密钥跑不起来」。
 *
 * 所以这里定成：
 *   接口 + 默认本地实现 + 配置了凭据才启用真实服务
 *
 * | provider  | 需要什么                     | 用途 |
 *   | --------- | ---------------------------- | ---- |
 *   | `local`   | 什么都不用（**默认**）        | 验证码写日志 + 后台可见，内网/自测用 |
 *   | `smsbao`  | 短信宝的 user + key           | 最简单的国内短信服务，无需签名 |
 *   | `aliyun`  | 阿里云 AccessKey + 签名模板   | 最常见的国内短信服务（手写 HMAC-SHA1 签名） |
 *
 * 换 provider 只改环境变量，业务代码一行不动。
 *
 * **重要**：`local` 模式下验证码是明文可见的（写日志、后台能看），
 * 只适合开发与内网。生产环境必须配真实 provider。
 */
import crypto from 'node:crypto';

/* ------------------------------------------------------------------ 工具 */

const percentEncode = (str) =>
  encodeURIComponent(String(str)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

const now = () => Date.now();

/* ------------------------------------------------------------------ 本地 */

/**
 * 默认实现：不发短信，把验证码写进日志，并在后台「短信验证码」页可见。
 * 这样零配置也能把「找回密码」整条链路跑通。
 */
export class LocalSms {
  constructor() {
    this.kind = 'local';
    this.name = '本地（不发送）';
  }

  async send({ phone, code, purpose }) {
    const masked = maskPhone(phone);
    console.log(`[sms] ${masked} ${purpose} 验证码：${code}（本地模式，未真实发送）`);
    return { ok: true, provider: 'local', maskedPhone: masked };
  }
}

/* ------------------------------------------------------------------ 短信宝 */

/**
 * 短信宝（https://www.smsbao.com/）。接口简单，不需要签名算法，适合小站点。
 * 文档：http://api.smsbao.com/sms?u=USERNAME&p=PASSWORD&m=PHONE&c=CONTENT
 */
export class SmsbaoSms {
  constructor(cfg) {
    this.kind = 'smsbao';
    this.name = '短信宝';
    this.user = cfg.user;
    this.key = cfg.key;
  }

  async send({ phone, code, purpose }) {
    const text = `【光屿】${code}，${purposeLabel(purpose)}，5 分钟内有效。`;
    const url = `https://api.smsbao.com/sms?u=${encodeURIComponent(this.user)}&p=${encodeURIComponent(this.key)}&m=${encodeURIComponent(phone)}&c=${encodeURIComponent(text)}`;
    const res = await fetch(url, { method: 'GET' });
    const body = (await res.text()).trim();
    // 短信宝返回 0 表示成功
    if (!res.ok || body !== '0') {
      throw new Error(`短信发送失败（短信宝返回 ${body || res.status}）`);
    }
    return { ok: true, provider: 'smsbao', maskedPhone: maskPhone(phone) };
  }
}

/* ------------------------------------------------------------------ 阿里云 */

/**
 * 阿里云短信（dysmsapi.aliyuncs.com）。手写 HMAC-SHA1 签名，不装 SDK。
 * 规范：https://help.aliyun.com/document_detail/44268.html
 */
export class AliyunSms {
  constructor(cfg) {
    this.kind = 'aliyun';
    this.name = '阿里云短信';
    this.accessKeyId = cfg.accessKeyId;
    this.accessKeySecret = cfg.accessKeySecret;
    this.signName = cfg.signName;
    this.templateCode = cfg.templateCode;
    this.regionId = cfg.regionId || 'cn-hangzhou';
    this.host = cfg.host || 'dysmsapi.aliyuncs.com';
  }

  async send({ phone, code, purpose }) {
    const params = {
      AccessKeyId: this.accessKeyId,
      Action: 'SendSms',
      Format: 'JSON',
      PhoneNumbers: phone,
      RegionId: this.regionId,
      SignName: this.signName,
      TemplateCode: this.templateCode,
      TemplateParam: JSON.stringify({ code }),
      Version: '2017-05-25',
    };
    // 1. 参数按字典序排序并做 RFC3986 编码
    const canonical = Object.keys(params)
      .sort()
      .map((k) => `${percentEncode(k)}=${percentEncode(params[k])}`)
      .join('&');
    // 2. 待签串
    const stringToSign = `GET&%2F&${percentEncode(canonical)}`;
    // 3. HMAC-SHA1 签名（密钥后面要加 '&'）
    const signature = crypto
      .createHmac('sha1', `${this.accessKeySecret}&`)
      .update(stringToSign)
      .digest('base64');
    const url = `https://${this.host}/?${canonical}&Signature=${percentEncode(signature)}`;
    const res = await fetch(url, { method: 'GET' });
    const body = await res.text();
    let data = {};
    try {
      data = JSON.parse(body);
    } catch {
      throw new Error(`短信发送失败（返回不是 JSON）`);
    }
    if (data.Code !== 'OK') {
      throw new Error(`短信发送失败：${data.Message || data.Code}`);
    }
    return { ok: true, provider: 'aliyun', maskedPhone: maskPhone(phone) };
  }
}

/* ------------------------------------------------------------------ 工具函数 */

/** 手机号脱敏：138****8000 */
export function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length < 7) return s;
  return s.slice(0, 3) + '****' + s.slice(-4);
}

/** 手机号格式校验：国家码 + 号码，6-15 位数字 */
export function isValidPhone(phone) {
  return /^\+?[1-9]\d{5,14}$/.test(String(phone || '').trim());
}

/** 短信里的用途说明 */
function purposeLabel(purpose) {
  if (purpose === 'bind') return '绑定手机号';
  if (purpose === 'reset') return '重置密码';
  if (purpose === 'login') return '登录验证';
  return '验证';
}

/* ------------------------------------------------------------------ 工厂 */

/** 读配置。缺任何一项都视为该 provider 未启用。 */
export function readSmsConfig(env = process.env) {
  const mode = (env.GUANGYU_SMS || 'local').trim().toLowerCase();
  if (mode === 'smsbao') {
    const user = (env.GUANGYU_SMSBAO_USER || '').trim();
    const key = (env.GUANGYU_SMSBAO_KEY || '').trim();
    if (user && key) return { kind: 'smsbao', user, key };
    console.warn('[sms] GUANGYU_SMS=smsbao 但凭据不完整，回退到本地实现');
    return null;
  }
  if (mode === 'aliyun') {
    const accessKeyId = (env.GUANGYU_ALIYUN_SMS_KEY_ID || '').trim();
    const accessKeySecret = (env.GUANGYU_ALIYUN_SMS_KEY_SECRET || '').trim();
    const signName = (env.GUANGYU_ALIYUN_SMS_SIGN || '').trim();
    const templateCode = (env.GUANGYU_ALIYUN_SMS_TEMPLATE || '').trim();
    if (accessKeyId && accessKeySecret && signName && templateCode) {
      return { kind: 'aliyun', accessKeyId, accessKeySecret, signName, templateCode };
    }
    console.warn('[sms] GUANGYU_SMS=aliyun 但凭据不完整，回退到本地实现');
    return null;
  }
  return null;
}

export function createSmsProvider(env = process.env) {
  const cfg = readSmsConfig(env);
  if (!cfg) return new LocalSms();
  if (cfg.kind === 'smsbao') return new SmsbaoSms(cfg);
  if (cfg.kind === 'aliyun') return new AliyunSms(cfg);
  return new LocalSms();
}

/** 短信验证码的用途 */
export const SMS_PURPOSES = ['bind', 'reset', 'login'];

/** 验证码有效期（毫秒）与最大尝试次数 */
export const SMS_CODE_TTL_MS = 10 * 60 * 1000;
export const SMS_CODE_MAX_ATTEMPTS = 5;

/** 生成 6 位数字验证码 */
export function generateCode() {
  return String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
}

/** 码的哈希（不落明文） */
export function hashCode(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}
