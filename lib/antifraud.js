/**
 * 反作弊：设备指纹 + 投票聚集检测 + 风控标记
 * ---------------------------------------------------------------
 * 设计前提（v2 规格 §5.3 / §8）：
 *
 * 1. **只标记，不惩罚。** 家庭共用一台电脑、网吧、公司电脑是常态，
 *    指纹相同不等于作弊。这里只写 `risk_flags`，交给管理员在风控看板里
 *    判断；封禁是管理员显式动作，代码里没有任何自动封禁路径。
 *
 * 2. **指纹单向。** 原始 deviceId 只存在于浏览器 localStorage，
 *    服务端存的是 `HMAC-SHA256(secret, deviceId + UA + Accept-Language)`。
 *    拿到库也反查不出设备，只能确认「两次请求来自同一台设备」。
 *
 * 3. **secret 要跨重启稳定。** 密钥每次重启都变的话，同一台设备重启后
 *    就变成新指纹，历史聚集证据全部断裂。缺 `GUANGYU_SECRET` 时
 *    生成随机密钥并持久化到 `data/.secret`（权限 0600）。
 *
 * 4. **检测是幂等的。** 每次投票后都跑一遍，同一条规则在同一个目标上
 *    只留一条 open 标记 —— 否则一局可疑对决能刷出几百条重复记录，
 *    看板就没法看了。
 *
 * 依赖方向：antifraud.js → db.js（单向，与 points.js / social.js 同级）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, db, transaction } from './db.js';

/* ------------------------------------------------------------------ 密钥 */

const SECRET_FILE = path.join(DATA_DIR, '.secret');

/**
 * 读取指纹密钥。
 *
 * 顺序：环境变量 → 数据目录里的 .secret → 生成并落盘。
 * 落盘失败（只读目录）时退化为进程内随机密钥：指纹仍可用，
 * 只是重启后不稳定 —— 记一条告警而不是让服务起不来。
 *
 * @param {Record<string,string|undefined>} [env]
 * @param {{ dataDir?: string, warn?: (msg:string)=>void }} [opts] 测试可注入
 * @returns {{ secret: string, source: 'env' | 'file' | 'generated' | 'ephemeral' }}
 */
export function loadFingerprintSecret(env = process.env, opts = {}) {
  const fromEnv = String(env.GUANGYU_SECRET || '').trim();
  if (fromEnv) return { secret: fromEnv, source: 'env' };

  const dir = opts.dataDir || DATA_DIR;
  const file = path.join(dir, '.secret');
  const warn = opts.warn || (() => {});
  if (dir !== DATA_DIR) {
    // 测试注入的目录：只读写那个目录，不去碰真实数据目录
  }

  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 16) return { secret: existing, source: 'file' };
  } catch {
    /* 不存在或不可读 —— 下面生成 */
  }

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, generated, { mode: 0o600 });
    return { secret: generated, source: 'generated' };
  } catch (err) {
    warn(`[antifraud] 指纹密钥无法落盘，本次使用临时密钥（重启后设备指纹会变）：${err.message}`);
    return { secret: crypto.randomBytes(32).toString('hex'), source: 'ephemeral' };
  }
}

const loaded = loadFingerprintSecret(process.env, {
  warn: (m) => console.error(m),
});

/** 本进程使用的指纹密钥。测试可临时替换（见 withSecret）。 */
let secret = loaded.secret;

/** 密钥来源，启动日志/后台看板用来说明指纹是否稳定 */
export const secretSource = loaded.source;

/** 测试用：临时替换密钥跑一段逻辑，结束后还原。 */
export function withSecret(next, fn) {
  const prev = secret;
  secret = next;
  try {
    return fn();
  } finally {
    secret = prev;
  }
}

/* -------------------------------------------------------------- 设备指纹 */

/** 用户代理与语言里和指纹有关的部分：截断，避免超长头拖垮哈希 */
function normalizeSignal(value, maxLen) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/**
 * 计算设备指纹。
 *
 * 三个输入缺一不可：
 *   · deviceId —— 浏览器生成并持久化，清缓存就会换一个新的（这是本方案的已知弱点）
 *   · UA       —— 同一台设备换浏览器 = 不同指纹，合理
 *   · Accept-Language —— 家庭里两个人共用电脑但语言偏好不同时会分开，减少误判
 *
 * @param {{ deviceId: string, userAgent?: string, acceptLanguage?: string }} input
 * @returns {string} 64 位十六进制
 */
export function deviceFingerprint({ deviceId, userAgent, acceptLanguage }) {
  const id = normalizeSignal(deviceId, 128);
  if (!id) return '';
  const ua = normalizeSignal(userAgent, 400);
  const lang = normalizeSignal(acceptLanguage, 120);
  return crypto.createHmac('sha256', secret).update(`${id}\n${ua}\n${lang}`).digest('hex');
}

/** 请求头里取设备 ID 的头部名 */
export const DEVICE_HEADER = 'x-device-id';

/**
 * 从请求头算指纹；没有设备 ID 时返回空串（匿名/老客户端不参与检测，
 * 但**不影响任何业务行为** —— 指纹只是旁路证据）。
 */
export function fingerprintOf(req) {
  if (!req?.headers) return '';
  const raw = req.headers[DEVICE_HEADER] || req.headers[DEVICE_HEADER.toUpperCase()] || '';
  const deviceId = Array.isArray(raw) ? raw[0] : raw;
  return deviceFingerprint({
    deviceId,
    userAgent: req.headers['user-agent'],
    acceptLanguage: req.headers['accept-language'],
  });
}

/* ------------------------------------------------------------ 记录与检测 */

/** 三条规则的阈值，集中在这里便于调参与单元测试 */
export const RISK_RULES = {
  /** 同一局里 ≥3 个不同账号共享同一指纹 */
  sharedDeviceVoters: 3,
  /** 同一指纹在 ≥5 局中 100% 站同一侧（且总票数达到这个数） */
  sideBiasMinBattles: 5,
  /** 同一指纹关联 ≥3 个账号 */
  multiAccountDevices: 3,
};

/**
 * 登记「这个账号用过这台设备」，返回该设备的累计账号数。
 * 幂等：同一账号同一设备重复调用只更新 last_seen。
 */
export function touchDevice(userId, deviceHash) {
  if (!deviceHash) return 0;
  return transaction(() => {
    const now = Date.now();
    db.prepare(
      `INSERT INTO devices (device_hash, first_seen, last_seen, user_count, battle_count, note)
       VALUES (?, ?, ?, 0, 0, '')
       ON CONFLICT(device_hash) DO UPDATE SET last_seen = excluded.last_seen`,
    ).run(deviceHash, now, now);
    db.prepare(
      'INSERT OR IGNORE INTO user_devices (user_id, device_hash, created_at) VALUES (?, ?, ?)',
    ).run(userId, deviceHash, now);
    const n = db.prepare('SELECT COUNT(*) AS n FROM user_devices WHERE device_hash = ?').get(deviceHash).n;
    db.prepare('UPDATE devices SET user_count = ? WHERE device_hash = ?').run(n, deviceHash);
    return n;
  });
}

/** 记录一次投票时的设备快照。没有指纹时跳过。 */
export function recordVoteDevice(battleId, userId, deviceHash) {
  if (!deviceHash) return;
  db.prepare(
    `INSERT INTO vote_devices (battle_id, user_id, device_hash, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(battle_id, user_id) DO UPDATE SET device_hash = excluded.device_hash`,
  ).run(battleId, userId, deviceHash, Date.now());
  db.prepare(
    'UPDATE devices SET battle_count = (SELECT COUNT(DISTINCT battle_id) FROM vote_devices WHERE device_hash = ?) WHERE device_hash = ?',
  ).run(deviceHash, deviceHash);
}

/**
 * 落一条风控标记。同一 (kind, targetType, targetKey) 已有 open 标记时**不重复写**：
 * 检测每次都跑，重复写会让看板被同一条证据灌满。
 *
 * `targetKey` 是去重键：battle 用局号、device 用指纹。数据库上有一条
 * `(kind, target_type, target_key) WHERE status='open'` 的唯一索引兜底，
 * 所以即使并发调用也不会插出两条 open。
 *
 * @returns {boolean} 是否新增
 */
export function flagRisk({ kind, targetType, targetId = 0, targetKey = '', detail = '' }) {
  const key = String(targetKey || (targetId ? String(targetId) : ''));
  const exists = db
    .prepare(
      "SELECT 1 AS ok FROM risk_flags WHERE kind = ? AND target_type = ? AND target_key = ? AND status = 'open'",
    )
    .get(kind, targetType, key);
  if (exists) {
    // 证据在累积（更多账号、更多局），把最新情况补进去，但只留一条记录
    db.prepare(
      "UPDATE risk_flags SET detail = ? WHERE kind = ? AND target_type = ? AND target_key = ? AND status = 'open'",
    ).run(String(detail).slice(0, 500), kind, targetType, key);
    return false;
  }
  db.prepare(
    'INSERT INTO risk_flags (kind, target_type, target_id, target_key, detail, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(kind, targetType, targetId, key, String(detail).slice(0, 500), 'open', Date.now());
  return true;
}

/**
 * 对一局对决跑聚集检测。
 *
 * @param {number} battleId
 * @returns {{ flagged: string[], sharedDevices: Array<{deviceHash:string, users:number[]}> }}
 */
export function scanBattle(battleId) {
  const flagged = [];
  const rows = db
    .prepare('SELECT user_id, device_hash FROM vote_devices WHERE battle_id = ?')
    .all(battleId);

  const byDevice = new Map();
  for (const r of rows) {
    if (!byDevice.has(r.device_hash)) byDevice.set(r.device_hash, []);
    byDevice.get(r.device_hash).push(r.user_id);
  }

  const sharedDevices = [];
  for (const [deviceHash, users] of byDevice) {
    if (users.length < RISK_RULES.sharedDeviceVoters) continue;
    sharedDevices.push({ deviceHash, users });
    const added = flagRisk({
      kind: 'device_shared_vote',
      targetType: 'battle',
      targetId: battleId,
      targetKey: `${battleId}:${deviceHash}`,
      detail: `同一设备 ${deviceHash.slice(0, 12)}… 在本局投出 ${users.length} 票（用户 ${users.join('、')}）`,
    });
    if (added) flagged.push('device_shared_vote');
  }
  return { flagged, sharedDevices };
}

/**
 * 对一台设备跑「跨局」检测：侧向偏置与多账号。
 * 每次投票后调用一次，代价是两条聚合查询。
 *
 * @param {string} deviceHash
 * @returns {{ flagged: string[], bias: {battles:number, side:string}|null, accounts:number }}
 */
export function scanDevice(deviceHash) {
  if (!deviceHash) return { flagged: [], bias: null, accounts: 0 };
  const flagged = [];

  const accounts = db
    .prepare('SELECT COUNT(*) AS n FROM user_devices WHERE device_hash = ?')
    .get(deviceHash).n;

  if (accounts >= RISK_RULES.multiAccountDevices) {
    const names = db
      .prepare(
        `SELECT u.username FROM user_devices d JOIN users u ON u.id = d.user_id
         WHERE d.device_hash = ? ORDER BY u.id LIMIT 10`,
      )
      .all(deviceHash)
      .map((r) => r.username);
    if (
      flagRisk({
        kind: 'multi_account',
        targetType: 'device',
        targetId: 0,
        targetKey: deviceHash,
        // 完整指纹存在 target_key 里（也是去重键），证据文本只放前 12 位：
        // 看板一行能读完，需要核对时去下面「设备台账」看全量。
        detail: `设备 ${deviceHash.slice(0, 12)}… 关联 ${accounts} 个账号：${names.join('、')}`,
      })
    ) {
      flagged.push('multi_account');
    }
  }

  // 侧向偏置要的是「投给哪一侧」，side 存在 battle_votes 里；
  // vote_devices 只记设备快照。两张表按 (battle_id, user_id) 对齐。
  const votes = db
    .prepare(
      `SELECT v.battle_id, bv.side
       FROM vote_devices v JOIN battle_votes bv ON bv.battle_id = v.battle_id AND bv.user_id = v.user_id
       WHERE v.device_hash = ? ORDER BY v.created_at DESC LIMIT 50`,
    )
    .all(deviceHash);

  let bias = null;
  if (votes.length >= RISK_RULES.sideBiasMinBattles) {
    const battleIds = new Set(votes.map((v) => v.battle_id));
    const sides = new Set(votes.map((v) => v.side));
    // 每局只算一次（同一局里重复投票不可能，主键已保证），
    // 局数够多且**所有票都站同一侧**才是异常信号。
    if (battleIds.size >= RISK_RULES.sideBiasMinBattles && sides.size === 1) {
      const side = [...sides][0];
      bias = { battles: battleIds.size, side };
      if (
        flagRisk({
          kind: 'device_side_bias',
          targetType: 'device',
          targetId: 0,
          targetKey: deviceHash,
          detail: `设备 ${deviceHash.slice(0, 12)}… 在 ${battleIds.size} 局中 100% 投给 ${side} 侧`,
        })
      ) {
        flagged.push('device_side_bias');
      }
    }
  }

  return { flagged, bias, accounts };
}

/** 一次投票后的完整检测入口：登记 → 记录 → 单局检测 → 设备跨局检测 */
export function afterVote({ battleId = 0, userId, deviceHash }) {
  if (!deviceHash) return { flagged: [], accounts: 0 };
  return transaction(() => {
    touchDevice(userId, deviceHash);
    // battleId 为 0 表示「只跑设备维度检测」（单测与后台重算用）；
    // 有真实对局时才落投票快照，否则会撞 battle_votes 的外键。
    const b = battleId ? (recordVoteDevice(battleId, userId, deviceHash), scanBattle(battleId)) : { flagged: [], sharedDevices: [] };
    const d = scanDevice(deviceHash);
    return { flagged: [...b.flagged, ...d.flagged], accounts: d.accounts, sharedDevices: b.sharedDevices };
  });
}

/* ---------------------------------------------------------------- 看板 */

/** 风控标记列表（默认只看 open） */
export function listRiskFlags({ status = 'open', limit = 100 } = {}) {
  const where = status === 'all' ? '' : 'WHERE status = ?';
  const params = status === 'all' ? [] : [status];
  return db
    .prepare(`SELECT * FROM risk_flags ${where} ORDER BY id DESC LIMIT ?`)
    .all(...params, limit)
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      targetType: r.target_type,
      targetId: r.target_id,
      // 去重键：battle 是「局号:指纹」，device 是指纹。证据文本只放前缀，
      // 需要精确定位「是哪台设备」时用这个字段，不要靠解析 detail。
      targetKey: r.target_key,
      detail: r.detail,
      status: r.status,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
      resolvedBy: r.resolved_by,
    }));
}

/** 处理一条标记：resolved（真有问题，已处置）/ dismissed（误报，忽略） */
export function resolveRiskFlag(id, status, adminId) {
  db.prepare('UPDATE risk_flags SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ?').run(
    status,
    Date.now(),
    adminId,
    id,
  );
}

/** 设备列表：按关联账号数倒序，看板首页用 */
export function listDevices({ limit = 50 } = {}) {
  return db
    .prepare('SELECT * FROM devices ORDER BY user_count DESC, last_seen DESC LIMIT ?')
    .all(limit)
    .map((d) => ({
      deviceHash: d.device_hash,
      firstSeen: d.first_seen,
      lastSeen: d.last_seen,
      userCount: d.user_count,
      battleCount: d.battle_count,
      note: d.note,
      users: db
        .prepare(
          `SELECT u.id, u.username, u.display_name FROM user_devices d JOIN users u ON u.id = d.user_id
           WHERE d.device_hash = ? ORDER BY u.id`,
        )
        .all(d.device_hash)
        .map((u) => ({ id: u.id, username: u.username, displayName: u.display_name })),
    }));
}

/** 看板汇总数字 */
export function riskSummary() {
  const one = (sql, ...a) => db.prepare(sql).get(...a).n;
  return {
    openFlags: one("SELECT COUNT(*) AS n FROM risk_flags WHERE status = 'open'"),
    devices: one('SELECT COUNT(*) AS n FROM devices'),
    sharedDevices: one('SELECT COUNT(*) AS n FROM devices WHERE user_count >= ?', RISK_RULES.multiAccountDevices),
    votesTracked: one('SELECT COUNT(*) AS n FROM vote_devices'),
    secretSource,
  };
}

/**
 * 作废一局可疑对决的**决策与执行**住在 arena.js：
 * 那里才有对决生命周期、ELO 与积分冲正所需的信息。
 * antifraud.js 只负责「发现证据、落标记」，不碰对决状态 —— 依赖保持单向。
 */
