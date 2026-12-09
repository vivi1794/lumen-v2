/**
 * 路由共享层。
 * 从原 server.js 的 import、工具段与跨段局部 helper 逐字搬迁，行为不变。
 * 路由模块通过 `import * as S from "./shared.js"` 取用，避免 handler 原文被改写。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { UPLOAD_DIR, bookmarks, comments, consents, curations, db, events, follows, lexicon, likes, modlogs, piiAudit, reports, sessions, smsCodes, stats, transaction, uploadTickets, users, verifications, workDownloads, works } from '../lib/db.js';
import { Moderator } from '../lib/moderation.js';
import { checkImage, imageReviewDecision, worksReviewOn } from '../lib/imagecheck.js';
import { aiDetect } from '../lib/aidetect.js';
import { LEGAL_DOCS, LEGAL_KEYS, legalDoc, legalVersions } from '../lib/legal.js';
import { getStorage } from '../lib/storage.js';
import { collectOrphanFiles, expireStaleTickets, startGarbageCollector } from '../lib/gc.js';
import {
  assertMessageable, blocks, conversations, notifications, notifyMentions, publicUsers, sendMessage,
} from '../lib/social.js';
import {
  TIERS, acceptBattle, adminRedemptions, createBattle, createRematch, declineBattle, finishBattle,
  getBattle, isShortRematch, listBattles, listRewards, myRedemptions, pointsHistory, redeemReward,
  setRedemptionStatus, settleDueBattles, tierOf, voteBattle, voidBattle,
} from '../lib/arena.js';
import {
  SEASON_MS, closeSeason, currentSeason, ladder, listSeasons, openSeason, seasonInfo,
  settleDueSeasons, softReset, userSeasonHistory,
} from '../lib/season.js';
import {
  THEME_CHAMPION_POINTS, autoJoinByTag, closeBrief, createBrief, getBrief, joinBrief, listBriefs, settleBrief,
} from '../lib/brief.js';
import { POINT_RULES, awardPoints, reversePoints, transferPoints } from '../lib/points.js';
import {
  RISK_RULES, afterVote, fingerprintOf, listDevices, listRiskFlags, resolveRiskFlag, riskSummary,
} from '../lib/antifraud.js';
import { CAPTCHA_THRESHOLD, createCaptcha, failures, invalidateCaptcha, verifyCaptcha } from '../lib/captcha.js';
import {
  SMS_CODE_TTL_MS, createSmsProvider, generateCode, hashCode, isValidPhone, maskPhone,
} from '../lib/sms.js';
import {
  decryptPii, encryptPii, idCardBirthday, idCardHash, isValidIdCard, isValidRealName,
  maskIdCard, maskName, piiEnabled, readPiiKey,
} from '../lib/pii.js';
import { cleanText, clampInt, createRateLimiter, fail, HttpError, json, readBody, readJson, safeDecode, serveStatic } from '../lib/util.js';
import { integrityEnabled, runReadinessChecks } from '../lib/ready.js';
import { clearSession, currentUser, hashPassword, issueSession, pickColor, publicUser, validators, verifyPassword } from '../lib/auth.js';
import { logError, logInfo, logRequest } from '../lib/log.js';

// 本文件位于 routes/ 子目录，仓库根要往上一层。
const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const moderator = new Moderator(lexicon.enabled());
/** 重新加载敏感词库：更新路由实际使用的这一份实例。 */
export function reloadLexicon() {
  moderator.setLexicon(lexicon.enabled());
}

const bucket = createRateLimiter();
// 存储实现可能来自对象存储，它的域名必须进 CSP，
// 否则浏览器会把「图片显示」和「直传」一起挡掉（img-src / connect-src）。
const STORAGE_ORIGINS = getStorage().cspOrigins();
const CSP = [
  "default-src 'self'",
  `img-src 'self' data: blob:${STORAGE_ORIGINS.map((o) => ` ${o}`).join('')}`,
  // 视频作品：播放器要能拉原片。对象存储域名同样得进白名单。
  `media-src 'self' blob:${STORAGE_ORIGINS.map((o) => ` ${o}`).join('')}`,
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  `connect-src 'self'${STORAGE_ORIGINS.map((o) => ` ${o}`).join('')}`,
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
const LIMITS_ON = process.env.GUANGYU_DEV_LIMITS !== 'off';
/** 限流开关：自动化测试时可关闭，正常运行保持开启 */
function limiter(...args) {
  return LIMITS_ON ? bucket(...args) : true;
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl / 同源表单
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function sniffImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

/**
 * 嗅探视频格式。
 *
 * 只认两种容器：
 *   mp4   —— ISO BMFF：第 4–8 字节是 'ftyp'（品牌紧随其后）
 *   webm  —— Matroska：魔数 0x1A45DFA3
 *
 * 只看魔数不解析容器结构：这是「这是什么类型」的第一道闸，不是解码器。
 * 真要防伪造成本太高，收益也不匹配（存的是给人看的视频，不是可执行文件）。
 */
function sniffVideo(buf) {
  if (buf.length > 12 && buf.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4';
  if (buf.length > 4 && buf.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'webm';
  return null;
}

function decodeImage(dataUrl, maxBytes) {
  if (typeof dataUrl !== 'string' || !dataUrl) throw new HttpError(400, '缺少图片数据');
  const m = /^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) throw new HttpError(400, '仅支持 JPG / PNG / WebP 格式');
  const buf = Buffer.from(m[1], 'base64');
  if (!buf.length) throw new HttpError(400, '图片数据无效');
  if (buf.length > maxBytes) throw new HttpError(413, `图片过大（上限 ${Math.round(maxBytes / 1048576)}MB），请压缩后重试`);
  const ext = sniffImage(buf);
  if (!ext) throw new HttpError(400, '图片内容校验失败，请更换文件');
  return { buf, ext };
}

/**
 * 落盘一个上传文件。
 * 走存储抽象：默认本地磁盘，配了 S3 兼容凭据后写对象存储。
 */
async function saveUpload(prefix, image, { maxBytes = 6 * 1024 * 1024 } = {}) {
  const { buf, ext } = decodeImage(image, maxBytes);
  const saved = await getStorage().save(`${prefix}.${ext}`, buf);
  return { url: saved.url, bytes: saved.bytes };
}

/**
 * 删除上传文件。
 * 当前无调用者：作品改软删除后不再删文件（已结算对决仍要显示参赛作品配图），
 * 文件清理由 GC 巡检负责。保留定义，留给后续的存储抽象任务改造。
 */
async function removeUpload(url) {
  if (!url) return;
  await getStorage().remove(url);
}

function guardText(text, kind, userId, targetType, targetId = 0, fieldLabel = '内容') {
  const result = moderator.filter(text);
  if (result.action === 'ok') return { text: result.text, action: 'ok' };
  modlogs.add({
    targetType,
    targetId,
    userId,
    action: result.action,
    categories: [...new Set(result.hits.map((h) => h.category))].join(','),
    excerpt: result.text,
  });
  if (result.action === 'block') {
    throw new HttpError(422, moderator.explain(result), { field: fieldLabel, action: 'block' });
  }
  return { text: result.text, action: result.action, hint: moderator.explain(result) };
}

function pubEvent(ev, viewer) {
  if (!ev) return ev;
  const isHost = viewer && ev.host && ev.host.id === viewer.id;
  const isAdmin = viewer && viewer.role === 'admin';
  const out = { ...ev };
  if (!isHost && !isAdmin) delete out.checkinCode;
  return out;
}

function userStats(userId) {
  const s = works.countByUser(userId);
  const followers = db.prepare('SELECT 0 AS n').get().n; // 预留关注关系
  return { works: s.n, likes: s.likes, followers };
}

function requireCaptcha(ctx, whenNeeded) {
  if (!whenNeeded) return;
  const { captchaId, captchaCode } = ctx.body;
  const r = verifyCaptcha(captchaId, captchaCode);
  if (!r.ok) {
    invalidateCaptcha(captchaId);
    // 没填和填错要说两件事：用户可能只是密码错了，还没看到验证码框
    const message = r.reason === 'missing' ? '请先填写验证码' : '验证码不正确，请重新输入';
    throw new HttpError(400, message, { needCaptcha: true, captchaReason: r.reason });
  }
}

const UPLOAD_SLOTS = {
  full: { maxBytes: 6 * 1024 * 1024, suffix: '' },
  md: { maxBytes: 3 * 1024 * 1024, suffix: '-md' },
  thumb: { maxBytes: 1 * 1024 * 1024, suffix: '-th' },
  // 视频：原片直传，不转码。单独走一个直传端点（体积上限差两个数量级）。
  video: { maxBytes: 100 * 1024 * 1024, suffix: '', kind: 'video' },
  // 封面：客户端从视频里抽的第一帧，仍是图片，走图片那条路。
  poster: { maxBytes: 1 * 1024 * 1024, suffix: '-poster', kind: 'image' },
};
const UPLOAD_EXTS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
/** 视频格式白名单 */
const VIDEO_EXTS = { 'video/mp4': 'mp4', 'video/webm': 'webm' };
/** 视频直传的请求体上限（原片 100MB + 一点余量） */
const VIDEO_BODY_LIMIT = 105 * 1024 * 1024;
const TICKET_TTL_MS = 30 * 60 * 1000;

/**
 * 下架一件作品（软删 + 积分冲正）。删作品与注销账号共用这一段，
 * 保证两条路径的账目处理完全一致。
 */
function takeDownWork(id, actorId) {
  return transaction(() => {
    const r = works.takeDown(id);
    // 作品有「已采纳」标记但建议评论行已不存在：认不出建议者是谁 → 不冲正（否则是孤儿扣分），
    // 也不清标记（清了就等于静默吞掉那笔 +30）。留一条审核痕迹。
    if (r.adoptUnresolved) {
      modlogs.add({
        targetType: 'work',
        targetId: id,
        userId: actorId,
        action: 'adopt-anomaly',
        excerpt: '作品有已采纳标记但建议评论缺失，未冲正积分',
      });
      return r;
    }
    // 只有账上确实有对应的 +30 发放流水才冲正。
    // 老库（v1 时代发放的行没有 ref_type/ref_id）配不上 → 不冲正，宁可不退也不乱扣。
    if (r.bestAdviceId && r.hasAward) {
      reversePoints(r.bestAdviceUserId, POINT_RULES.bestAdvice, '作品被删除，建议采纳已失效，积分冲正', {
        type: 'best_advice',
        id: r.bestAdviceId,
      });
    }
    return r;
  });
}

/**
 * 可操作的作品：软删除的作品（status='removed'）对外等同于不存在。
 * 行还在（已结算对决要显示参赛作品配图），但不能再被评论、点赞、采纳建议。
 */
function liveWork(id) {
  const w = works.byId(id, 0);
  return w && w.status !== 'removed' ? w : null;
}

const smsProvider = createSmsProvider(process.env);
/** 是否启用「绑定手机号后登录要短信码」 */
const PHONE_2FA = (process.env.GUANGYU_PHONE_2FA || 'on').trim().toLowerCase() !== 'off';
/** 同一号码同一用途的冷却时间（默认 1 分钟；测试环境可调小） */
const SMS_COOLDOWN_MS = Number(process.env.GUANGYU_SMS_COOLDOWN_MS || 60_000);
/** 同一号码同一用途，每小时最多发几条 */
const SMS_HOURLY_LIMIT = Number(process.env.GUANGYU_SMS_HOURLY_LIMIT || 5);

async function sendSmsCode({ phone, purpose, userId = 0 }) {
  const normalized = String(phone || '').trim();
  if (!isValidPhone(normalized)) throw new HttpError(400, '手机号格式不对');
  // 防短信轰炸：同一号码同一用途，冷却期内 1 条、每小时有限条
  const minuteAgo = Date.now() - SMS_COOLDOWN_MS;
  if (SMS_COOLDOWN_MS > 0 && smsCodes.recentCount(normalized, purpose, minuteAgo) > 0) {
    throw new HttpError(429, '验证码刚发过，请一分钟后再试');
  }
  const hourAgo = Date.now() - 3600_000;
  if (smsCodes.recentCount(normalized, purpose, hourAgo) >= SMS_HOURLY_LIMIT) {
    throw new HttpError(429, '这个号码发得太频繁了，请一小时后再试');
  }
  const code = generateCode();
  const id = crypto.randomBytes(12).toString('hex');
  const expiresAt = Date.now() + SMS_CODE_TTL_MS;
  const isLocal = smsProvider.kind === 'local';
  smsCodes.create({
    id,
    userId,
    phone: normalized,
    codeHash: hashCode(code),
    // 只有 local 模式才留明文，方便后台直接看到；真实短信模式下永远为空
    codePlain: isLocal ? code : '',
    purpose,
    expiresAt,
  });
  await smsProvider.send({ phone: normalized, code, purpose });
  return { id, phone: normalized };
}

/** 校验短信码 */
function checkSmsCode({ phone, purpose, code }) {
  const row = smsCodes.find({ phone, purpose });
  if (!row) throw new HttpError(400, '验证码无效或已过期');
  const a = Buffer.from(hashCode(String(code || '').trim()), 'hex');
  const b = Buffer.from(row.code_hash, 'hex');
  const match = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!match) {
    smsCodes.bumpAttempts(row.id);
    throw new HttpError(400, '验证码不正确');
  }
  smsCodes.markUsed(row.id);
  return row;
}

const PII_KEY = readPiiKey(process.env);

/** 审核列表用的脱敏视图（永远不含加密原文） */
function verificationMaskedView(v, user) {
  return {
    id: v.id,
    userId: v.user_id,
    username: user?.username || '',
    displayName: user?.display_name || '',
    avatarColor: user?.avatar_color || '#555',
    realName: v.real_name_mask,
    idCard: v.id_card_mask,
    status: v.status,
    reason: v.reason,
    createdAt: v.created_at,
    reviewedAt: v.reviewed_at,
    reviewedBy: v.reviewed_by,
    // 原文是否还在（审核通过后为 false）
    hasPlain: !!v.real_name_enc,
  };
}

/** 取作品标题（写审核日志用） */
function titleExcerpt(id) {
  const r = db.prepare('SELECT title FROM works WHERE id = ?').get(id);
  return r?.title || '';
}

// 统一重新导出：lib 符号 + 本地 helper/状态
export {
  UPLOAD_DIR,
  bookmarks,
  comments,
  consents,
  curations,
  db,
  events,
  follows,
  lexicon,
  likes,
  modlogs,
  piiAudit,
  reports,
  sessions,
  smsCodes,
  stats,
  transaction,
  uploadTickets,
  users,
  verifications,
  workDownloads,
  works,
  Moderator,
  checkImage,
  imageReviewDecision,
  worksReviewOn,
  aiDetect,
  LEGAL_DOCS,
  LEGAL_KEYS,
  legalDoc,
  legalVersions,
  getStorage,
  collectOrphanFiles,
  expireStaleTickets,
  startGarbageCollector,
  assertMessageable,
  blocks,
  conversations,
  notifications,
  notifyMentions,
  publicUsers,
  sendMessage,
  TIERS,
  acceptBattle,
  adminRedemptions,
  createBattle,
  declineBattle,
  finishBattle,
  getBattle,
  listBattles,
  listRewards,
  myRedemptions,
  pointsHistory,
  redeemReward,
  setRedemptionStatus,
  settleDueBattles,
  tierOf,
  voteBattle,
  voidBattle,
  POINT_RULES,
  awardPoints,
  reversePoints,
  transferPoints,
  RISK_RULES,
  afterVote,
  fingerprintOf,
  listDevices,
  listRiskFlags,
  resolveRiskFlag,
  riskSummary,
  CAPTCHA_THRESHOLD,
  createCaptcha,
  failures,
  invalidateCaptcha,
  verifyCaptcha,
  SMS_CODE_TTL_MS,
  createSmsProvider,
  generateCode,
  hashCode,
  isValidPhone,
  maskPhone,
  decryptPii,
  encryptPii,
  idCardBirthday,
  idCardHash,
  isValidIdCard,
  isValidRealName,
  maskIdCard,
  maskName,
  piiEnabled,
  readPiiKey,
  cleanText,
  clampInt,
  createRateLimiter,
  fail,
  HttpError,
  json,
  readBody,
  readJson,
  safeDecode,
  serveStatic,
  integrityEnabled,
  runReadinessChecks,
  clearSession,
  currentUser,
  hashPassword,
  issueSession,
  pickColor,
  publicUser,
  validators,
  verifyPassword,
  logError,
  logInfo,
  logRequest,
  http,
  fs,
  path,
  crypto,
  ROOT,
  PUBLIC_DIR,
  PORT,
  HOST,
  moderator,
  bucket,
  STORAGE_ORIGINS,
  CSP,
  LIMITS_ON,
  limiter,
  originAllowed,
  sniffImage,
  sniffVideo,
  decodeImage,
  saveUpload,
  removeUpload,
  guardText,
  pubEvent,
  userStats,
  requireCaptcha,
  UPLOAD_SLOTS,
  UPLOAD_EXTS,
  VIDEO_EXTS,
  VIDEO_BODY_LIMIT,
  TICKET_TTL_MS,
  takeDownWork,
  liveWork,
  smsProvider,
  PHONE_2FA,
  SMS_COOLDOWN_MS,
  SMS_HOURLY_LIMIT,
  sendSmsCode,
  checkSmsCode,
  PII_KEY,
  verificationMaskedView,
  titleExcerpt,
  // 赛季 / 复仇赛
  SEASON_MS,
  closeSeason,
  currentSeason,
  ladder,
  listSeasons,
  openSeason,
  seasonInfo,
  settleDueSeasons,
  softReset,
  userSeasonHistory,
  createRematch,
  isShortRematch,
  // 命题（主题挑战 / 练习场）
  THEME_CHAMPION_POINTS,
  autoJoinByTag,
  closeBrief,
  createBrief,
  getBrief,
  joinBrief,
  listBriefs,
  settleBrief,
};
