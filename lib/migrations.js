/**
 * 版本化数据库迁移
 * ---------------------------------------------------------------
 * v1 = 基线：现有全部建表语句（幂等，旧库执行后结构不变）
 * 每个版本独立事务；迁移必须幂等，可重复执行。
 * 追加新版本时只增不改，永远不要修改已发布版本的 up()。
 */

/**
 * 给老库补列：列不存在才 ALTER。
 * 导出供后续迁移版本复用，避免每个版本各写一遍 PRAGMA table_info 守卫。
 */
export function ensureColumn(db, table, column, ddl) {
  const exists = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  if (!exists) throw new Error(`ensureColumn: 表 ${table} 不存在，无法补列 ${column}`);
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

export const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline',
    up(db) {
      db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  avatar_color  TEXT NOT NULL DEFAULT '#c9a227',
  bio           TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL DEFAULT 'user',
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS works (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  tags          TEXT NOT NULL DEFAULT '[]',
  camera        TEXT NOT NULL DEFAULT '',
  lens          TEXT NOT NULL DEFAULT '',
  aperture      TEXT NOT NULL DEFAULT '',
  shutter       TEXT NOT NULL DEFAULT '',
  iso           TEXT NOT NULL DEFAULT '',
  file          TEXT NOT NULL,
  thumb         TEXT NOT NULL,
  color         TEXT NOT NULL DEFAULT '#1a1a1a',
  width         INTEGER NOT NULL DEFAULT 0,
  height        INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'published',
  like_count    INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS likes (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_id    INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, work_id)
);

CREATE TABLE IF NOT EXISTS bookmarks (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_id    INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, work_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id    INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id  INTEGER,
  content    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'published',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  creator_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  cover       TEXT NOT NULL DEFAULT '',
  city        TEXT NOT NULL DEFAULT '',
  venue       TEXT NOT NULL DEFAULT '',
  address     TEXT NOT NULL DEFAULT '',
  starts_at   INTEGER NOT NULL,
  ends_at     INTEGER NOT NULL DEFAULT 0,
  capacity    INTEGER NOT NULL DEFAULT 0,
  fee_cents   INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'published',
  checkin_code TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event_signups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'going',
  note       TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL,
  target_id   INTEGER NOT NULL,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open',
  created_at  INTEGER NOT NULL,
  resolver_id INTEGER,
  resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS moderation_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL,
  target_id   INTEGER NOT NULL DEFAULT 0,
  user_id     INTEGER NOT NULL DEFAULT 0,
  action      TEXT NOT NULL,
  categories  TEXT NOT NULL DEFAULT '',
  excerpt     TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lexicon (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  word       TEXT NOT NULL UNIQUE,
  level      TEXT NOT NULL DEFAULT 'mask',
  category   TEXT NOT NULL DEFAULT '未分类',
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS battles (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  challenger_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  opponent_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_a         INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  work_b         INTEGER REFERENCES works(id) ON DELETE SET NULL,
  status         TEXT NOT NULL DEFAULT 'pending',
  theme          TEXT NOT NULL DEFAULT '',
  message        TEXT NOT NULL DEFAULT '',
  votes_a        INTEGER NOT NULL DEFAULT 0,
  votes_b        INTEGER NOT NULL DEFAULT 0,
  winner_id      INTEGER,
  rating_a_before INTEGER NOT NULL DEFAULT 0,
  rating_b_before INTEGER NOT NULL DEFAULT 0,
  rating_a_delta  INTEGER NOT NULL DEFAULT 0,
  rating_b_delta  INTEGER NOT NULL DEFAULT 0,
  points_a       INTEGER NOT NULL DEFAULT 0,
  points_b       INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  accepted_at    INTEGER NOT NULL DEFAULT 0,
  ends_at        INTEGER NOT NULL DEFAULT 0,
  finished_at    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS battle_votes (
  battle_id  INTEGER NOT NULL REFERENCES battles(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  side       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (battle_id, user_id)
);

CREATE TABLE IF NOT EXISTS comment_helpful (
  comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (comment_id, user_id)
);

CREATE TABLE IF NOT EXISTS point_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta      INTEGER NOT NULL,
  reason     TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rewards (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cost        INTEGER NOT NULL,
  stock       INTEGER NOT NULL DEFAULT 0,
  image       TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'published',
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS redemptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reward_id  INTEGER NOT NULL REFERENCES rewards(id) ON DELETE CASCADE,
  cost       INTEGER NOT NULL,
  contact    TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_works_created ON works (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_works_user ON works (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_work ON comments (work_id, created_at);
CREATE INDEX IF NOT EXISTS idx_events_start ON events (starts_at);
CREATE INDEX IF NOT EXISTS idx_signups_event ON event_signups (event_id, status);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_battles_status ON battles (status, ends_at);
CREATE INDEX IF NOT EXISTS idx_battles_users ON battles (challenger_id, opponent_id);
CREATE INDEX IF NOT EXISTS idx_points_user ON point_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_redemptions_user ON redemptions (user_id, created_at DESC);
`);

      // 老库补列（对全新库是空操作）
      ensureColumn(db, 'users', 'rating', 'rating INTEGER NOT NULL DEFAULT 1000');
      ensureColumn(db, 'users', 'points', 'points INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'users', 'wins', 'wins INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'users', 'losses', 'losses INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'users', 'battle_count', 'battle_count INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'works', 'kind', "kind TEXT NOT NULL DEFAULT 'showcase'");
      ensureColumn(db, 'comments', 'kind', "kind TEXT NOT NULL DEFAULT 'comment'");
      ensureColumn(db, 'comments', 'is_best', 'is_best INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'comments', 'helpful', 'helpful INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 2,
    name: 'point-ledger',
    up(db) {
      // 积分流水要能指向被冲正的来源（建议/作品/兑换），供 Task 3 的冲正审计使用。
      ensureColumn(db, 'point_logs', 'ref_type', "ref_type TEXT NOT NULL DEFAULT ''");
      ensureColumn(db, 'point_logs', 'ref_id', 'ref_id INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 3,
    name: 'best-advice-ledger',
    up(db) {
      // 「已被采纳」的事实要有一处权威记录：works.best_advice_id 指向那条建议。
      // comments.is_best 只是冗余标记（软删除后仍留在行上），不能单独作为判定依据。
      ensureColumn(db, 'works', 'best_advice_id', 'best_advice_id INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'works', 'best_advice_awarded', 'best_advice_awarded INTEGER NOT NULL DEFAULT 0');

      // 回填：老库里「已采纳」只记在 comments.is_best 上。
      // 不对齐的话，老作品会漏掉「只能采纳一条」的限制（还能再被采纳一次、白拿 30 分）。
      db.exec(`
        UPDATE works
        SET best_advice_id = (
              SELECT c.id FROM comments c
              WHERE c.work_id = works.id AND c.is_best = 1
              ORDER BY c.id LIMIT 1
            ),
            best_advice_awarded = 1
        WHERE best_advice_id = 0
          AND EXISTS (SELECT 1 FROM comments c WHERE c.work_id = works.id AND c.is_best = 1)
      `);
    },
  },
  {
    version: 4,
    name: 'work-soft-delete',
    up(db) {
      // 作品改软删除（修 P1-1）：行要留着——battles.work_a 是 ON DELETE CASCADE，
      // 物理删会把已结算的对决记录整条抹掉，而用户的段位与积分不会回滚。
      // deleted_at 记录删除时间，彻底清理（删文件 + 删行）留给管理员的后台动作。
      ensureColumn(db, 'works', 'deleted_at', 'deleted_at INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 5,
    name: 'storage-upload',
    up(db) {
      // 多尺寸：作品详情页用 1080px 中图（file_md），瀑布流用 480px 缩略图（thumb），
      // 大图 file 保留 1800px。零依赖下服务端无法缩放图片（Node 内置没有图像处理能力），
      // 所以三档尺寸由客户端 Canvas 生成。这里只补列，老作品的 file_md 为空，
      // 前端取图时退回 file。
      ensureColumn(db, 'works', 'file_md', "file_md TEXT NOT NULL DEFAULT ''");

      // 上传票据：先申请票据、再把图片直传、最后只提交引用。
      // 这样图片字节不再以 base64 塞进 JSON 请求体（base64 会让请求体膨胀约 33%）。
      // 票据落库而不是放内存：服务重启不丢，也能追溯谁在什么时候申请过上传。
      db.exec(`
        CREATE TABLE IF NOT EXISTS upload_tickets (
          id         TEXT PRIMARY KEY,
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind       TEXT NOT NULL DEFAULT 'work',
          slots      TEXT NOT NULL DEFAULT '[]',
          state      TEXT NOT NULL DEFAULT 'pending',
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tickets_user ON upload_tickets (user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tickets_state ON upload_tickets (state, expires_at);
      `);
    },
  },
  {
    version: 6,
    name: 'download-gate',
    up(db) {
      // 下载门槛：由摄影师自己设置，作用在 1800px 大图档上。
      //   none   —— 不开放下载（默认）
      //   free   —— 自由下载
      //   points —— 积分下载，所需积分记在 download_points，积分归摄影师
      ensureColumn(db, 'works', 'download_policy', "download_policy TEXT NOT NULL DEFAULT 'none'");
      ensureColumn(db, 'works', 'download_points', 'download_points INTEGER NOT NULL DEFAULT 0');

      // 下载记录：既是「已下载过」的凭据（积分档每人只扣一次），
      // 也是下载次数的来源。cost > 0 表示这一条是付费下载。
      db.exec(`
        CREATE TABLE IF NOT EXISTS work_downloads (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          work_id    INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          cost       INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_downloads_work ON work_downloads (work_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_downloads_user ON work_downloads (user_id, created_at DESC);
      `);
    },
  },
  {
    version: 7,
    name: 'social-messaging',
    up(db) {
      // 私信会话。user_a 恒小于 user_b，(user_a, user_b) 唯一 —— 一对人只有一条会话线。
      // status: pending（陌生人首条，等待对方接受）| accepted | declined
      // read_a / read_b 记录双方各自读到的最后一条消息 id，用来算未读数。
      db.exec(`
        CREATE TABLE IF NOT EXISTS conversations (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          user_a     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          user_b     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          status     TEXT NOT NULL DEFAULT 'accepted',
          read_a     INTEGER NOT NULL DEFAULT 0,
          read_b     INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (user_a, user_b)
        );
        CREATE INDEX IF NOT EXISTS idx_conv_a ON conversations (user_a, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_conv_b ON conversations (user_b, updated_at DESC);

        CREATE TABLE IF NOT EXISTS messages (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          conv_id    INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          content    TEXT NOT NULL,
          status     TEXT NOT NULL DEFAULT 'published',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages (conv_id, id);

        CREATE TABLE IF NOT EXISTS blocks (
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, blocked_id)
        );

        CREATE TABLE IF NOT EXISTS notifications (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          type        TEXT NOT NULL,
          actor_id    INTEGER NOT NULL DEFAULT 0,
          target_type TEXT NOT NULL DEFAULT '',
          target_id   INTEGER NOT NULL DEFAULT 0,
          payload     TEXT NOT NULL DEFAULT '{}',
          read_at     INTEGER NOT NULL DEFAULT 0,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, id DESC);
      `);
    },
  },
  {
    version: 8,
    name: 'captcha-auth',
    up(db) {
      // 图形验证码。code_hash 只存哈希（库被拖走也读不出答案）。
      // used_at 非 0 表示已作废（一次性），attempts 记录猜错次数。
      db.exec(`
        CREATE TABLE IF NOT EXISTS captchas (
          id         TEXT PRIMARY KEY,
          code_hash  TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          attempts   INTEGER NOT NULL DEFAULT 0,
          used_at    INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_captchas_expires ON captchas (expires_at);

        -- 登录/注册失败计数：用于自适应触发验证码。
        -- ip 不落库，存的是加盐哈希。
        CREATE TABLE IF NOT EXISTS auth_failures (
          scope      TEXT NOT NULL,
          target     TEXT NOT NULL,
          count      INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (scope, target)
        );
      `);
    },
  },
  {
    version: 9,
    name: 'phone-auth',
    up(db) {
      // 手机号绑定与短信验证码。
      // phone 为空串表示未绑定；phone_verified_at 非 0 表示已验证。
      ensureColumn(db, 'users', 'phone', "phone TEXT NOT NULL DEFAULT ''");
      ensureColumn(db, 'users', 'phone_verified_at', 'phone_verified_at INTEGER NOT NULL DEFAULT 0');
      // 一个手机号只能绑一个账号（部分唯一索引：空串不参与）
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_unique
          ON users (phone) WHERE phone <> '';
      `);

      // 短信验证码。code_hash 只存哈希；purpose 区分用途，防止「绑定的码」被拿去重置密码。
      // code_plain 只在 local 模式（不配短信服务）下写入，方便后台直接看到验证码；
      // 配了真实短信服务时它永远是空串。
      db.exec(`
        CREATE TABLE IF NOT EXISTS sms_codes (
          id         TEXT PRIMARY KEY,
          user_id    INTEGER NOT NULL DEFAULT 0,
          phone      TEXT NOT NULL,
          code_hash  TEXT NOT NULL,
          code_plain TEXT NOT NULL DEFAULT '',
          purpose    TEXT NOT NULL,
          attempts   INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          used_at    INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_sms_codes_phone ON sms_codes (phone, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_sms_codes_user ON sms_codes (user_id, created_at DESC);
      `);
    },
  },
  {
    version: 10,
    name: 'realname-verification',
    up(db) {
      // 已实名标记（与手机号验证是两回事：手机号是联系方式，实名是身份证明）
      ensureColumn(db, 'users', 'verified_at', 'verified_at INTEGER NOT NULL DEFAULT 0');
      // 实名认证。原文（姓名、身份证号）用服务端密钥加密存，
      // 审核列表只读脱敏值。id_card_hash 是加 pepper 的 HMAC，
      // 用来保证「一个身份证只能绑一个账号」，又不至于被穷举出明文。
      db.exec(`
        CREATE TABLE IF NOT EXISTS verifications (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          real_name_enc  TEXT NOT NULL DEFAULT '',
          id_card_enc    TEXT NOT NULL DEFAULT '',
          real_name_mask TEXT NOT NULL DEFAULT '',
          id_card_mask   TEXT NOT NULL DEFAULT '',
          id_card_hash   TEXT NOT NULL DEFAULT '',
          status         TEXT NOT NULL DEFAULT 'pending',
          reason         TEXT NOT NULL DEFAULT '',
          reviewed_by    INTEGER NOT NULL DEFAULT 0,
          reviewed_at    INTEGER NOT NULL DEFAULT 0,
          created_at     INTEGER NOT NULL,
          updated_at     INTEGER NOT NULL,
          delete_after   INTEGER NOT NULL DEFAULT 0
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_verifications_idcard
          ON verifications (id_card_hash) WHERE id_card_hash <> '';
        CREATE INDEX IF NOT EXISTS idx_verifications_status ON verifications (status, created_at DESC);

        -- 谁在什么时候看了谁的实名原文、做了什么审核动作。
        -- 这是合规要求：查看明文必须留痕。
        CREATE TABLE IF NOT EXISTS pii_audit (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          actor_id       INTEGER NOT NULL,
          target_user_id INTEGER NOT NULL,
          action         TEXT NOT NULL,
          created_at     INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pii_audit_target ON pii_audit (target_user_id, created_at DESC);
      `);
    },
  },
  {
    version: 11,
    name: 'follows-curations',
    up(db) {
      // 关注关系。双向索引是必要的：要查「谁关注了我」和「我关注了谁」两个方向。
      db.exec(`
        CREATE TABLE IF NOT EXISTS follows (
          follower_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          following_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at   INTEGER NOT NULL,
          PRIMARY KEY (follower_id, following_id)
        );
        CREATE INDEX IF NOT EXISTS idx_follows_following ON follows (following_id, created_at DESC);
      `);

      // 策展合集：用户建合集，往里加**自己的**作品。visibility 决定是否公开。
      db.exec(`
        CREATE TABLE IF NOT EXISTS curations (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title       TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          cover       TEXT NOT NULL DEFAULT '',
          visibility  TEXT NOT NULL DEFAULT 'public',
          created_at  INTEGER NOT NULL,
          updated_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_curations_user ON curations (user_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS curation_works (
          curation_id INTEGER NOT NULL REFERENCES curations(id) ON DELETE CASCADE,
          work_id     INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
          created_at  INTEGER NOT NULL,
          PRIMARY KEY (curation_id, work_id)
        );
        CREATE INDEX IF NOT EXISTS idx_curation_works_work ON curation_works (work_id);
      `);
    },
  },
  {
    version: 12,
    name: 'legal-consents',
    up(db) {
      // 协议同意留痕。注册时勾了《用户协议》《隐私政策》《社区公约》，
      // 三份各记一行：记的是**版本号** —— 条款改了之后，
      // 才能说清「当时同意的是哪一版」。
      // ip_hash 只存哈希：留痕要的是「同一个 IP 同意过」，不是原始 IP。
      db.exec(`
        CREATE TABLE IF NOT EXISTS user_consents (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          doc        TEXT NOT NULL,
          version    TEXT NOT NULL,
          agreed_at  INTEGER NOT NULL,
          ip_hash    TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_user_consents_user ON user_consents (user_id, agreed_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_user_consents_unique ON user_consents (user_id, doc, version);
      `);
    },
  },
  {
    version: 13,
    name: 'works-review-queue',
    up(db) {
      // 「先审后发」的作品审核队列。
      // moderation_status 默认 'ok' —— 不开开关就不改变任何现有行为。
      // 开了开关（GUANGYU_WORKS_REVIEW=1）时新作品进 'pending'，
      // 管理员在后台放行（'ok'）或驳回（'rejected'）。
      db.exec(`
        ALTER TABLE works ADD COLUMN moderation_status TEXT NOT NULL DEFAULT 'ok';
        ALTER TABLE works ADD COLUMN moderation_note  TEXT NOT NULL DEFAULT '';
        ALTER TABLE works ADD COLUMN moderated_by     INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE works ADD COLUMN moderated_at     INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX IF NOT EXISTS idx_works_moderation ON works (moderation_status, created_at DESC);
      `);
    },
  },
  {
    version: 14,
    name: 'anti-cheat',
    up(db) {
      // 反作弊：设备指纹 + 投票聚集检测 + 风控标记。
      //
      // 设计前提（来自 v2 规格 §5.3 与 §8 风险表）：
      //   · **只标记，不自动封禁**。家庭共用一台电脑是完全正常的事，
      //     指纹撞了不等于作弊；封禁必须由管理员在风控看板里显式操作。
      //   · 指纹是**单向哈希**：原始 deviceId 只存在用户浏览器里，
      //     服务端只保存 HMAC 结果，反查不出设备。
      //
      // devices       一个指纹一行；user_count / battle_count 是冗余计数，便于看板排序
      // user_devices  账号 ↔ 指纹，多对多（一个设备多人用 = 多账号嫌疑的直接证据）
      // vote_devices  每一次投票当时的指纹快照 —— 用户换设备/清 localStorage 后，
      //               历史投票仍然带着当时的指纹，聚集检测才有依据
      // risk_flags    命中规则后落的标记，status: open | resolved | dismissed
      db.exec(`
        CREATE TABLE IF NOT EXISTS devices (
          device_hash  TEXT PRIMARY KEY,
          first_seen   INTEGER NOT NULL,
          last_seen    INTEGER NOT NULL,
          user_count   INTEGER NOT NULL DEFAULT 0,
          battle_count INTEGER NOT NULL DEFAULT 0,
          note         TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS user_devices (
          user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_hash TEXT NOT NULL REFERENCES devices(device_hash) ON DELETE CASCADE,
          created_at  INTEGER NOT NULL,
          PRIMARY KEY (user_id, device_hash)
        );
        CREATE INDEX IF NOT EXISTS idx_user_devices_hash ON user_devices (device_hash);

        CREATE TABLE IF NOT EXISTS vote_devices (
          battle_id   INTEGER NOT NULL REFERENCES battles(id) ON DELETE CASCADE,
          user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_hash TEXT NOT NULL,
          created_at  INTEGER NOT NULL,
          PRIMARY KEY (battle_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_vote_devices_hash ON vote_devices (device_hash, created_at DESC);

        CREATE TABLE IF NOT EXISTS risk_flags (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          kind        TEXT NOT NULL,
          target_type TEXT NOT NULL DEFAULT '',
          target_id   INTEGER NOT NULL DEFAULT 0,
          target_key  TEXT NOT NULL DEFAULT '',
          detail      TEXT NOT NULL DEFAULT '',
          status      TEXT NOT NULL DEFAULT 'open',
          created_at  INTEGER NOT NULL,
          resolved_at INTEGER NOT NULL DEFAULT 0,
          resolved_by INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_risk_status ON risk_flags (status, created_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_risk_open_unique
          ON risk_flags (kind, target_type, target_key) WHERE status = 'open';
      `);

      // 作废一局可疑对决要留档（v1 的教训：物理删除会级联抹掉证据，
      // battles.work_a 是 ON DELETE CASCADE）。所以用状态 + 原因 + 操作人。
      ensureColumn(db, 'battles', 'void_reason', "void_reason TEXT NOT NULL DEFAULT ''");
      ensureColumn(db, 'battles', 'voided_at', 'voided_at INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'battles', 'voided_by', 'voided_by INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 15,
    name: 'season-rematch',
    up(db) {
      // 赛季制 + 复仇赛（设计文档 §3.1）。
      //
      // seasons       每季一行。status: active | closed。28 天一届。
      // user_seasons  赛季结算快照 —— rating_before/after、峰值、季末名次。
      //               users.rating 永远表示「当前赛季实时分」，历史留在这张表里。
      //
      // 软重置保留 40% 进度：newRating = 1000 + round((oldRating - 1000) * 0.4)
      // 既压住 ELO 长期通胀，又不至于清零造成挫败。
      db.exec(`
        CREATE TABLE IF NOT EXISTS seasons (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          name        TEXT NOT NULL DEFAULT '',
          started_at  INTEGER NOT NULL,
          ended_at    INTEGER NOT NULL DEFAULT 0,
          status      TEXT NOT NULL DEFAULT 'active',
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_seasons_status ON seasons (status, started_at);

        CREATE TABLE IF NOT EXISTS user_seasons (
          season_id     INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
          user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          rating_before INTEGER NOT NULL,
          rating_after  INTEGER NOT NULL,
          peak_rating   INTEGER NOT NULL DEFAULT 0,
          rank_at_close INTEGER NOT NULL DEFAULT 0,
          battles       INTEGER NOT NULL DEFAULT 0,
          wins          INTEGER NOT NULL DEFAULT 0,
          losses        INTEGER NOT NULL DEFAULT 0,
          created_at    INTEGER NOT NULL,
          PRIMARY KEY (season_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_user_seasons_user ON user_seasons (user_id, season_id);
      `);

      // 复仇赛指向原局；0 表示不是复赛。
      ensureColumn(db, 'battles', 'rematch_of', 'rematch_of INTEGER NOT NULL DEFAULT 0');
      // 复赛免改 ELO 的判定要能快速按「这一对用户」查上一局，加个组合索引。
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_battles_rematch ON battles (rematch_of) WHERE rematch_of > 0;',
      );

      // 本赛季出战数：赛季重置时归零，K 值随之回到 40。
      // 与 users.battle_count（生涯累计）分开，否则段位重置后新人永不吃高 K。
      ensureColumn(db, 'users', 'season_battle_count', 'season_battle_count INTEGER NOT NULL DEFAULT 0');
      // 本赛季峰值分：结算时写快照用。
      ensureColumn(db, 'users', 'peak_rating', 'peak_rating INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 16,
    name: 'briefs',
    up(db) {
      // 命题（设计文档 §3.1 主题挑战 / §3.2 练习场深化）。
      //
      // 诊断任务 / 构图练习 / 主题挑战**统一为一张 briefs 表**，用 kind 区分赛道，
      // 不做两套结构近似的子系统。
      //
      // briefs        命题本体：题目 + 标签 + 时间窗。tag 用来自动收作品 ——
      //               窗口内发布带该标签的作品即视为参赛。
      // brief_entries 参赛记录：哪件作品参加了哪个命题。
      //               note 放「我想问的问题」（练习场里作者自述的困惑）。
      db.exec(`
        CREATE TABLE IF NOT EXISTS briefs (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          kind       TEXT NOT NULL DEFAULT 'theme',
          title      TEXT NOT NULL,
          brief      TEXT NOT NULL DEFAULT '',
          tag        TEXT NOT NULL DEFAULT '',
          starts_at  INTEGER NOT NULL,
          ends_at    INTEGER NOT NULL,
          status     TEXT NOT NULL DEFAULT 'active',
          created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_briefs_status ON briefs (status, starts_at, ends_at);
        CREATE INDEX IF NOT EXISTS idx_briefs_kind ON briefs (kind, status);

        CREATE TABLE IF NOT EXISTS brief_entries (
          brief_id   INTEGER NOT NULL REFERENCES briefs(id) ON DELETE CASCADE,
          work_id    INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
          note       TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          PRIMARY KEY (brief_id, work_id)
        );
        CREATE INDEX IF NOT EXISTS idx_brief_entries_work ON brief_entries (work_id);
      `);
    },
  },
  {
    version: 17,
    name: 'video-aigc-lanes',
    up(db) {
      // 视频作品口 + AIGC 独立赛道（设计文档 §3）。
      //
      // 两个**正交**维度：
      //   media_type —— photo / video，决定展示形态（静态图 or 播放器）
      //   is_ai      —— 0 / 1，决定赛道归属与合规义务
      // 赛道由 is_ai 推导：real（实拍）/ aigc。
      //
      // 赛道隔离落在三个地方：
      //   ① works.is_ai       —— 作品属于哪条赛道
      //   ② battles.lane     —— 对局锁定赛道（历史稳定，不随作品事后改判而变）
      //   ③ users.rating_ai  —— AIGC 赛道**独立**的一套 ELO 与战绩
      //
      // 实拍赛道沿用既有的 rating / battle_count / wins / losses，一行不改；
      // AIGC 赛道用带 _ai 后缀的平行字段，互不干扰（AI 刷分刷不动实拍段位）。
      //
      // 既有对局一律算实拍赛道（lane='real'），语义与改动前完全一致。
      db.exec(`
        ALTER TABLE works ADD COLUMN media_type TEXT NOT NULL DEFAULT 'photo';
        ALTER TABLE works ADD COLUMN is_ai INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE works ADD COLUMN ai_tool TEXT NOT NULL DEFAULT '';
        ALTER TABLE works ADD COLUMN ai_note TEXT NOT NULL DEFAULT '';
        ALTER TABLE works ADD COLUMN video_url TEXT NOT NULL DEFAULT '';
        ALTER TABLE works ADD COLUMN duration INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE works ADD COLUMN video_bytes INTEGER NOT NULL DEFAULT 0;

        ALTER TABLE battles ADD COLUMN lane TEXT NOT NULL DEFAULT 'real';

        ALTER TABLE users ADD COLUMN rating_ai INTEGER NOT NULL DEFAULT 1000;
        ALTER TABLE users ADD COLUMN peak_rating_ai INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN battle_count_ai INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN wins_ai INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN losses_ai INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN arena_ban_until INTEGER NOT NULL DEFAULT 0;

        CREATE INDEX IF NOT EXISTS idx_works_media ON works (media_type, status);
        CREATE INDEX IF NOT EXISTS idx_works_ai ON works (is_ai, status);
        CREATE INDEX IF NOT EXISTS idx_battles_lane ON battles (lane, status);
      `);
    },
  },
];

/** 当前已应用的最大版本号；库还没有 schema_migrations 表时返回 0 */
export function currentVersion(db) {
  const exists = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get('schema_migrations');
  if (!exists) return 0;
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get();
  return row?.v ?? 0;
}

/** 版本号升序排列 + 重复检测；同一版本号出现两次直接抛错，避免被执行两遍 */
function validateMigrations(migrations) {
  const list = migrations.slice().sort((a, b) => a.version - b.version);
  const seen = new Set();
  for (const m of list) {
    if (seen.has(m.version)) throw new Error(`迁移版本号重复: v${m.version}`);
    seen.add(m.version);
  }
  return list;
}

export function runMigrations(db, migrations = MIGRATIONS) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  )`);
  const list = validateMigrations(migrations);
  const applied = [];
  for (const m of list) {
    // 快路径：无锁读版本号，已应用的版本直接跳过、不碰写锁。
    // 否则稳态重启时（库已迁移完），只要别的连接持锁超过 busy_timeout，
    // 服务就会以「迁移 vN 失败: database is locked」起不来。
    if (currentVersion(db) >= m.version) continue;

    // 慢路径：确实有版本要应用 → 进事务拿写锁，再读一次版本号。
    let began = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      began = true;
      // 拿锁后必须重新读：等待写锁期间可能已有别的进程应用了该版本。
      // 快路径读到过期的版本号也靠这一复检兜底。
      if (currentVersion(db) >= m.version) {
        db.exec('ROLLBACK');
        began = false;
        continue;
      }
      m.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        m.version,
        m.name,
        Date.now(),
      );
      db.exec('COMMIT');
      began = false;
      applied.push(m.version);
    } catch (err) {
      if (began) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // 回滚本身失败不掩盖原始异常
        }
      }
      throw new Error(`迁移 v${m.version} (${m.name}) 失败: ${err.message}`, { cause: err });
    }
  }
  return applied;
}
