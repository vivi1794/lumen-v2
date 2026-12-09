/**
 * 社交与消息：私信 + @提及 + 拉黑 + 通知
 * ---------------------------------------------------------------
 * **为什么私信必须捆绑治理，不能只做发送端**
 *
 * 私信是摄影社区里约炮、导流、盗图、骚扰的主战场。
 * 而光屿的核心卖点之一恰恰是治理（三级词库、举报、审核队列、封禁）。
 * 如果只做「能发私信」而不做屏蔽/举报/限流，等于给平台开了
 * 一个绕过后台治理的后门：所有被内容审核拦下的导流请求，
 * 搬到私信里就完全合规了。
 *
 * 所以下面四项是**捆绑交付**，不是可选项：
 *   ① 拉黑 —— 拉黑后对方发不出消息，被拉黑者看不到我的会话
 *   ② 陌生人首条消息需要对方接受（pending → accepted）
 *   ③ 频率限制（陌生人请求有配额）
 *   ④ 私信举报（进已有的 reports 表，走同一套审核队列）
 *
 * 明确不做：位置信息、在线状态、已读回执以外的隐私数据。
 *
 * 依赖方向：social.js → db.js（单向，与 points.js 同级）。
 */
import { db, transaction, users } from './db.js';
import { HttpError } from './util.js';

/**
 * 用户名允许中文/字母/数字/下划线，2-20 位 —— @提及的解析规则必须与之一致。
 *
 * 末尾的 (?![...]) 是必需的：没有它，@一个 21 位的名字会被截断成前 20 位，
 * 从而误 @ 到另一个真实存在的用户。用户名超长时应当**不解析**，而不是解析成前缀。
 */
const MENTION_RE = /@([\p{Script=Han}A-Za-z0-9_]{2,20})(?![@\p{Script=Han}A-Za-z0-9_])/gu;

/** 会话里两人的排序键：user_a 恒小于 user_b，保证 (user_a,user_b) 唯一 */
function pairOf(a, b) {
  return a < b ? [a, b] : [b, a];
}

/* ------------------------------------------------------------------ 提及 */

/** 从文本里解析出被 @ 的用户名（去重、保持出现顺序） */
export function parseMentions(text) {
  const out = [];
  const seen = new Set();
  const s = String(text || '');
  MENTION_RE.lastIndex = 0;
  let m;
  while ((m = MENTION_RE.exec(s)) !== null) {
    const name = m[1];
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= 10) break;
  }
  return out;
}

/**
 * 给被 @ 的人发通知。
 * 规则：不 @ 自己、不 @ 不存在的用户、不 @ 被封禁的账号。
 * @param {string} text 被解析的原文
 * @param {{actorId:number, targetType:string, targetId:number}} ctx
 * @returns {number[]} 实际通知到的人 id
 */
export function notifyMentions(text, { actorId, targetType, targetId }) {
  const names = parseMentions(text);
  if (!names.length) return [];
  const notified = [];
  for (const name of names) {
    const u = db.prepare('SELECT id, status FROM users WHERE username = ?').get(name);
    if (!u || u.status !== 'active') continue;
    if (u.id === actorId) continue; // 不 @ 自己
    notifications.add({
      userId: u.id,
      type: 'mention',
      actorId,
      targetType,
      targetId,
      payload: { username: name },
      preview: String(text || '').slice(0, 80),
    });
    notified.push(u.id);
  }
  return notified;
}

/* ------------------------------------------------------------------ 拉黑 */

export const blocks = {
  /** 拉黑：对方发不出消息，且对方看不到我的会话 */
  add(userId, blockedId) {
    if (userId === blockedId) throw new HttpError(400, '不能拉黑自己');
    db.prepare(
      'INSERT OR IGNORE INTO blocks (user_id, blocked_id, created_at) VALUES (?, ?, ?)',
    ).run(userId, blockedId, Date.now());
  },
  remove(userId, blockedId) {
    db.prepare('DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?').run(userId, blockedId);
  },
  /** 我拉黑了对方 */
  isBlocked(userId, targetId) {
    return !!db
      .prepare('SELECT 1 AS ok FROM blocks WHERE user_id = ? AND blocked_id = ?')
      .get(userId, targetId);
  },
  /** 对方拉黑了我 */
  blockedBy(userId, targetId) {
    return !!db
      .prepare('SELECT 1 AS ok FROM blocks WHERE user_id = ? AND blocked_id = ?')
      .get(targetId, userId);
  },
  list(userId) {
    return db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_color, b.created_at
         FROM blocks b JOIN users u ON u.id = b.blocked_id
         WHERE b.user_id = ? ORDER BY b.created_at DESC`,
      )
      .all(userId);
  },
};

/* ------------------------------------------------------------------ 通知 */

export const notifications = {
  add({ userId, type, actorId = 0, targetType = '', targetId = 0, payload = {}, preview = '' }) {
    const info = db
      .prepare(
        `INSERT INTO notifications (user_id, type, actor_id, target_type, target_id, payload, read_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        userId,
        type,
        actorId,
        targetType,
        targetId,
        JSON.stringify(payload || {}),
        Date.now(),
      );
    return Number(info.lastInsertRowid);
  },
  list(userId, limit = 40) {
    const rows = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(userId, limit);
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      actorId: r.actor_id,
      targetType: r.target_type,
      targetId: r.target_id,
      payload: (() => {
        try {
          return JSON.parse(r.payload);
        } catch {
          return {};
        }
      })(),
      preview: r.preview,
      read: !!r.read_at,
      createdAt: r.created_at,
    }));
  },
  unreadCount(userId) {
    return db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at = 0').get(userId).n;
  },
  markRead(userId, ids = []) {
    if (!Array.isArray(ids) || !ids.length) return 0;
    const stmt = db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at = 0');
    let n = 0;
    for (const id of ids) {
      const info = stmt.run(Date.now(), Number(id), userId);
      n += Number(info.changes || 0);
    }
    return n;
  },
  markAllRead(userId) {
    const info = db
      .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at = 0')
      .run(Date.now(), userId);
    return Number(info.changes || 0);
  },
};

/* ------------------------------------------------------------------ 私信 */

export const conversations = {
  find(a, b) {
    const [x, y] = pairOf(a, b);
    return db.prepare('SELECT * FROM conversations WHERE user_a = ? AND user_b = ?').get(x, y) || null;
  },
  create(a, b, status = 'accepted') {
    const [x, y] = pairOf(a, b);
    const now = Date.now();
    const info = db
      .prepare(
        'INSERT INTO conversations (user_a, user_b, status, read_a, read_b, created_at, updated_at) VALUES (?, ?, ?, 0, 0, ?, ?)',
      )
      .run(x, y, status, now, now);
    return db.prepare('SELECT * FROM conversations WHERE id = ?').get(Number(info.lastInsertRowid));
  },
  /** 取（或建）两人之间的会话。status 为已有会话的状态。 */
  ensure(a, b, status = 'accepted') {
    return this.find(a, b) || this.create(a, b, status);
  },
  byId(id) {
    return db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) || null;
  },
  setStatus(id, status) {
    db.prepare('UPDATE conversations SET status = ? WHERE id = ?').run(status, id);
  },
  touch(id) {
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), id);
  },
  /** 对方是谁（相对 userId） */
  peerId(conv, userId) {
    return conv.user_a === userId ? conv.user_b : conv.user_a;
  },
  /**
   * 会话列表。
   * 被对方拉黑的会话对我不可见（拉黑者的隐私优先）。
   */
  listFor(userId) {
    const rows = db
      .prepare('SELECT * FROM conversations WHERE user_a = ? OR user_b = ? ORDER BY updated_at DESC')
      .all(userId, userId);
    const out = [];
    for (const c of rows) {
      const peer = this.peerId(c, userId);
      if (blocks.blockedBy(userId, peer)) continue; // 对方拉黑了我 → 会话不可见
      const readId = c.user_a === userId ? c.read_a : c.read_b;
      const unread = db
        .prepare('SELECT COUNT(*) AS n FROM messages WHERE conv_id = ? AND id > ? AND sender_id <> ?')
        .get(c.id, readId, userId).n;
      const last = db
        .prepare('SELECT id, content, sender_id, created_at FROM messages WHERE conv_id = ? ORDER BY id DESC LIMIT 1')
        .get(c.id);
      out.push({
        id: c.id,
        status: c.status,
        peerId: peer,
        unread,
        updatedAt: c.updated_at,
        last: last
          ? { id: last.id, content: last.content, senderId: last.sender_id, createdAt: last.created_at }
          : null,
      });
    }
    return out;
  },
  /** 收到的「陌生人消息请求」 */
  requestsFor(userId) {
    const rows = db
      .prepare("SELECT * FROM conversations WHERE user_b = ? AND status = 'pending' ORDER BY updated_at DESC")
      .all(userId);
    return rows.map((c) => {
      const last = db
        .prepare('SELECT id, content, sender_id, created_at FROM messages WHERE conv_id = ? ORDER BY id DESC LIMIT 1')
        .get(c.id);
      return {
        id: c.id,
        peerId: c.user_a,
        content: last?.content || '',
        createdAt: last?.created_at || c.created_at,
      };
    });
  },
  /** 我发出的、还没被接受的请求 */
  sentRequests(userId) {
    const rows = db
      .prepare("SELECT * FROM conversations WHERE user_a = ? AND status = 'pending' ORDER BY updated_at DESC")
      .all(userId);
    return rows.map((c) => ({
      id: c.id,
      peerId: c.user_b,
      createdAt: c.updated_at,
    }));
  },
  messages(convId, limit = 100) {
    return db
      .prepare('SELECT * FROM messages WHERE conv_id = ? ORDER BY id DESC LIMIT ?')
      .all(convId, limit)
      .reverse()
      .map((m) => ({
        id: m.id,
        convId: m.conv_id,
        senderId: m.sender_id,
        content: m.content,
        status: m.status,
        createdAt: m.created_at,
      }));
  },
  addMessage(convId, senderId, content) {
    const now = Date.now();
    const info = db
      .prepare(
        'INSERT INTO messages (conv_id, sender_id, content, status, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(convId, senderId, content, 'published', now);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, convId);
    return Number(info.lastInsertRowid);
  },
  markRead(convId, userId) {
    const conv = this.byId(convId);
    if (!conv) return;
    const last = db
      .prepare('SELECT COALESCE(MAX(id), 0) AS m FROM messages WHERE conv_id = ?')
      .get(convId).m;
    if (conv.user_a === userId) {
      db.prepare('UPDATE conversations SET read_a = ? WHERE id = ?').run(last, convId);
    } else {
      db.prepare('UPDATE conversations SET read_b = ? WHERE id = ?').run(last, convId);
    }
  },
  /** 我的未读私信总数（会话列表里的角标） */
  unreadCount(userId) {
    const rows = db
      .prepare('SELECT * FROM conversations WHERE user_a = ? OR user_b = ?')
      .all(userId, userId);
    let n = 0;
    for (const c of rows) {
      const peer = this.peerId(c, userId);
      if (blocks.blockedBy(userId, peer)) continue;
      const readId = c.user_a === userId ? c.read_a : c.read_b;
      n += db
        .prepare('SELECT COUNT(*) AS n FROM messages WHERE conv_id = ? AND id > ? AND sender_id <> ?')
        .get(c.id, readId, userId).n;
    }
    return n;
  },
  /** 我发出的、还没被接受的请求数量 */
  pendingRequestCount(userId) {
    return db
      .prepare("SELECT COUNT(*) AS n FROM conversations WHERE user_a = ? AND status = 'pending'")
      .get(userId).n;
  },
};

/** 批量取用户公开信息（会话列表用） */
export function publicUsers(ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return [];
  const rows = db
    .prepare(
      `SELECT id, username, display_name, avatar_color, status FROM users WHERE id IN (${list.map(() => '?').join(',')})`,
    )
    .all(...list);
  const out = new Map();
  for (const r of rows) {
    out.set(r.id, {
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      avatarColor: r.avatar_color,
      status: r.status,
    });
  }
  return [...out.values()];
}

/** 用户是否存在且可私信 */
export function assertMessageable(userId) {
  const u = users.byId(userId);
  if (!u) throw new HttpError(404, '用户不存在');
  if (u.status !== 'active') throw new HttpError(403, '该账号当前无法接收私信');
  return u;
}

/** 发消息 + 建会话 + 派通知，全部在一个事务里 */
export function sendMessage(fromUserId, toUserId, content) {
  return transaction(() => {
    const conv = conversations.ensure(fromUserId, toUserId, 'pending');
    const peer = conversations.peerId(conv, fromUserId);
    const id = conversations.addMessage(conv.id, fromUserId, content);
    if (conv.status === 'accepted') {
      notifications.add({
        userId: peer,
        type: 'message',
        actorId: fromUserId,
        targetType: 'conversation',
        targetId: conv.id,
        payload: { conversationId: conv.id },
        preview: String(content).slice(0, 80),
      });
    } else {
      notifications.add({
        userId: peer,
        type: 'message_request',
        actorId: fromUserId,
        targetType: 'conversation',
        targetId: conv.id,
        payload: { conversationId: conv.id },
        preview: String(content).slice(0, 80),
      });
    }
    return { id, conversationId: conv.id, status: conv.status };
  });
}
