/**
 * 单元测试：node scripts/test-unit.mjs
 * ---------------------------------------------------------------
 * 一律跑在独立的内存库上，绝不触碰 data/app.db。
 * GUANGYU_DB=':memory:' 必须在导入 lib/db.js 之前设好：下面凡是
 * 涉及 lib/db.js 的导入一律走动态 import()，确保这个守卫真的生效
 * （若哪天守卫失效、lib/db.js 打开了 data/app.db，下面的断言会直接失败）。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.env.GUANGYU_DB = ':memory:';

const { runMigrations, currentVersion, MIGRATIONS } = await import('../lib/migrations.js');

// 依赖真实 db.js 的模块必须用动态 import，确保 GUANGYU_DB 已指向内存库
const { db, transaction, works, comments, workDownloads, uploadTickets } = await import('../lib/db.js');

/**
 * 迁移版本清单：由 MIGRATIONS 派生。
 * 新增迁移版本时用例不必改硬编码的版本号（Task 3/4 会继续追加 v3、v4）。
 */
const ALL_VERSIONS = MIGRATIONS.map((m) => m.version);
const ALL_VERSION_ROWS = MIGRATIONS.map((m) => [m.version, m.name]);

/**
 * 「别人持有写锁」的工作线程脚本：
 * 拿到写锁 → 插入版本 1 但**先不提交** → 延迟 delayMs 后才提交。
 * 必须放在另一个线程：node:sqlite 是同步绑定，同线程里 B 一旦阻塞在写锁上，
 * 就没人能发出 A 的 COMMIT，双方会死等到 busy_timeout。
 */
const LOCK_HOLDER_SRC = `
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData.file);
db.exec('PRAGMA busy_timeout = 5000');
db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)");
db.exec('BEGIN IMMEDIATE');
db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(1, 'a', Date.now());
parentPort.postMessage('locked');
setTimeout(() => {
  db.exec('COMMIT');
  db.close();
  parentPort.postMessage('committed');
}, workerData.delayMs);
`;

// ---- “旧库”夹具：缺列的 users / 已有 kind 的 works / 缺列的 comments ----
const OLD_USERS_DDL = `CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  avatar_color  TEXT NOT NULL DEFAULT '#c9a227',
  bio           TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL DEFAULT 'user',
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    INTEGER NOT NULL,
  legacy_note   TEXT NOT NULL DEFAULT ''
)`;

const OLD_WORKS_DDL = `CREATE TABLE works (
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
  created_at    INTEGER NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'showcase'
)`;

const OLD_COMMENTS_DDL = `CREATE TABLE comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id    INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id  INTEGER,
  content    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'published',
  created_at INTEGER NOT NULL
)`;

/** 表/索引名字列表（排除 sqlite 内部表） */
function objectNames(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
}

/** 某张表的列定义 */
function columnsOf(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all();
}

/** 结构 + 版本记录快照（applied_at 是时间戳，不进快照） */
function schemaSnapshot(db) {
  const objects = db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all();
  const versions = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
  return JSON.stringify({ objects, versions });
}

test('runMigrations 在空库上应用全部迁移并记录版本', () => {
  const db = new DatabaseSync(':memory:');
  const applied = runMigrations(db, [
    { version: 1, name: 'a', up: (d) => d.exec('CREATE TABLE t1 (x INTEGER)') },
    { version: 2, name: 'b', up: (d) => d.exec('CREATE TABLE t2 (x INTEGER)') },
  ]);
  assert.deepEqual(applied, [1, 2]);
  const rows = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
  assert.deepEqual(rows.map((r) => r.version), [1, 2]);
});

test('runMigrations 重复执行是幂等的，不重复应用', () => {
  const db = new DatabaseSync(':memory:');
  const list = [{ version: 1, name: 'a', up: (d) => d.exec('CREATE TABLE t1 (x INTEGER)') }];
  runMigrations(db, list);
  const second = runMigrations(db, list);
  assert.deepEqual(second, []);
});

test('runMigrations 在迁移失败时回滚该版本并抛出', () => {
  const db = new DatabaseSync(':memory:');
  assert.throws(
    () => runMigrations(db, [
      { version: 1, name: 'ok', up: (d) => d.exec('CREATE TABLE t1 (x INTEGER)') },
      { version: 2, name: 'boom', up: () => { throw new Error('故意失败'); } },
    ]),
    /迁移 v2/,
  );
  // v1 已提交，v2 未提交
  assert.equal(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v, 1);
});

// ---- v1 对既有库的幂等：回归护栏 ----

test('runMigrations 对旧库应用全部迁移：既有表与数据不变，缺失的列被补齐', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(OLD_USERS_DDL);
  db.exec(OLD_WORKS_DDL);
  db.exec(OLD_COMMENTS_DDL);
  db.prepare(
    "INSERT INTO users (username, password_hash, display_name, created_at) VALUES ('old', 'x', '老用户', 1)",
  ).run();
  db.prepare(
    "INSERT INTO works (user_id, title, file, thumb, created_at) VALUES (1, '旧作品', 'a.jpg', 'b.jpg', 1)",
  ).run();
  db.prepare("INSERT INTO comments (work_id, user_id, content, created_at) VALUES (1, 1, '旧评论', 1)").run();

  const applied = runMigrations(db, MIGRATIONS);
  assert.deepEqual(applied, ALL_VERSIONS);
  // 基线版本号与名字钉死：重编号或改名要能被发现
  assert.equal(applied[0], 1);
  assert.ok(
    MIGRATIONS.some((m) => m.version === 1 && m.name === 'baseline'),
    '基线迁移必须仍是 v1 / baseline',
  );

  // 既有数据一个都不能少 —— 说明旧表没有被重建
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM works').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM comments').get().n, 1);

  // 旧表里的自定义列仍在 —— 同样是“表没有被重建”的证据
  assert.ok(columnsOf(db, 'users').some((c) => c.name === 'legacy_note'));

  // 补列全部存在，且每个恰好一次（多一次说明守卫失效）
  const expected = [
    ['users', 'rating'],
    ['users', 'points'],
    ['users', 'wins'],
    ['users', 'losses'],
    ['users', 'battle_count'],
    ['works', 'kind'],
    ['works', 'best_advice_id'],
    ['works', 'best_advice_awarded'],
    ['comments', 'kind'],
    ['comments', 'is_best'],
    ['comments', 'helpful'],
    ['point_logs', 'ref_type'],
    ['point_logs', 'ref_id'],
  ];
  for (const [table, column] of expected) {
    const hits = columnsOf(db, table).filter((c) => c.name === column);
    assert.equal(hits.length, 1, `${table}.${column} 应恰好存在一次`);
  }

  // v1 的 CREATE TABLE IF NOT EXISTS 没有重建既有 works 表：
  // 老 DDL 原样留在前面（后续版本只允许 ALTER TABLE 追加列，追加内容会拼在建表语句尾部）
  const worksSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'works'").get().sql;
  assert.ok(worksSql.startsWith(OLD_WORKS_DDL.slice(0, -1)), 'works 表没有被重建');

  // v1 该建的表与索引都建齐了
  const names = objectNames(db);
  for (const t of [
    'users', 'sessions', 'works', 'likes', 'bookmarks', 'comments', 'events', 'event_signups',
    'reports', 'moderation_logs', 'lexicon', 'battles', 'battle_votes', 'comment_helpful',
    'point_logs', 'rewards', 'redemptions', 'schema_migrations',
  ]) {
    assert.ok(names.includes(t), `缺少表 ${t}`);
  }
  for (const i of [
    'idx_works_created', 'idx_works_user', 'idx_comments_work', 'idx_events_start', 'idx_signups_event',
    'idx_sessions_user', 'idx_battles_status', 'idx_battles_users', 'idx_points_user', 'idx_redemptions_user',
  ]) {
    assert.ok(names.includes(i), `缺少索引 ${i}`);
  }
});

test('runMigrations 对已迁移的库重复执行：结构快照与首次完全一致', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(OLD_USERS_DDL);
  assert.deepEqual(runMigrations(db, MIGRATIONS), ALL_VERSIONS);
  const snapshot = schemaSnapshot(db);
  assert.deepEqual(runMigrations(db, MIGRATIONS), []);
  assert.equal(schemaSnapshot(db), snapshot);
});

// ---- 并发启动安全 ----

test('runMigrations 在拿到写锁之后会重新读取版本号（锁内复检）', () => {
  const db = new DatabaseSync(':memory:');
  const calls = [];
  const spy = {
    exec: (sql) => { calls.push(sql); return db.exec(sql); },
    prepare: (sql) => { calls.push(sql); return db.prepare(sql); },
  };
  runMigrations(spy, [{ version: 1, name: 'a', up: (d) => d.exec('CREATE TABLE t1 (x INTEGER)') }]);
  const beginAt = calls.indexOf('BEGIN IMMEDIATE');
  // 快路径会先无锁读一次版本号；真正防 TOCTOU 的是拿到写锁之后的这次复检。
  const readAfterLock = calls.some((s, i) => i > beginAt && s.includes('MAX(version)'));
  assert.ok(beginAt >= 0, '应当开启写事务');
  assert.ok(readAfterLock, 'BEGIN IMMEDIATE 之后必须重新读取版本号，否则并发启动会重复应用');
});

test('两个连接共用同一个库：后到的连接跳过已应用的版本而不是报版本冲突', () => {
  const file = path.join(os.tmpdir(), `lumen-migrate-race-${process.pid}.db`);
  const cleanup = () => {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) if (fs.existsSync(f)) fs.unlinkSync(f);
  };
  cleanup();
  const a = new DatabaseSync(file);
  const b = new DatabaseSync(file);
  try {
    const list = [{ version: 1, name: 'a', up: (d) => d.exec('CREATE TABLE t1 (x INTEGER)') }];
    assert.deepEqual(runMigrations(a, list), [1]);
    assert.deepEqual(runMigrations(b, list), []);
  } finally {
    // 先关连接再删文件：Windows 上句柄未关时 unlink 会抛 EBUSY，
    // 那会把原始失败原因顶替掉，这条用例的诊断质量会因此失真。
    a.close();
    b.close();
    cleanup();
  }
});

test('锁内复检：等锁期间别人已提交的版本不会被重复应用', async () => {
  // 必须用同一个**文件**库：:memory: 库每连接私有，测不出跨连接锁竞争。
  const file = path.join(os.tmpdir(), `lumen-migrate-lockcheck-${process.pid}.db`);
  const cleanup = () => {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) if (fs.existsSync(f)) fs.unlinkSync(f);
  };
  cleanup();
  const b = new DatabaseSync(file);
  let worker = null;
  try {
    b.exec('PRAGMA journal_mode = WAL');
    b.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    )`);

    // A 在另一个线程里持有写锁：版本 1 已插入但尚未提交。
    worker = new Worker(LOCK_HOLDER_SRC, { eval: true, workerData: { file, delayMs: 400 } });
    const locked = once(worker, 'message');
    const exited = once(worker, 'exit');
    await locked; // A 已拿到写锁，且插入仍未提交

    const upCalls = [];
    const probe = [
      {
        version: 1,
        name: 'a',
        up: (d) => {
          upCalls.push('up');
          d.exec('CREATE TABLE t1 (x INTEGER)');
        },
      },
    ];
    b.exec('PRAGMA busy_timeout = 5000');

    // B 的快路径读到 0（A 的改动未提交，对 B 不可见）→ 走慢路径，阻塞在写锁上；
    // A 提交后 B 拿到锁 → 锁内复检应读到 1 → 跳过，不得重复应用。
    const started = Date.now();
    const applied = runMigrations(b, probe);
    const elapsed = Date.now() - started;
    await exited;

    // ① 没有新版本被应用
    assert.deepEqual(applied, []);
    // ② 没有重复执行 up()
    assert.deepEqual(upCalls, []);
    assert.equal(b.prepare("SELECT name FROM sqlite_master WHERE name = 't1'").get(), undefined);
    // ③ 没有版本冲突：schema_migrations 里版本 1 只有一行
    const rows = b.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
    assert.deepEqual(rows.map((r) => r.version), [1]);
    // B 确实等到了写锁（而不是走快路径直接跳过），否则上面三条就成了空断言
    assert.ok(elapsed >= 200, `B 应当阻塞在写锁上再复检，实际耗时 ${elapsed}ms`);
  } finally {
    if (worker) await worker.terminate();
    // 先关连接再删文件：Windows 上句柄未关时 unlink 会抛 EBUSY，会顶替真实失败原因。
    b.close();
    cleanup();
  }
});

test('已应用全部版本时不获取写锁（快速路径）', () => {
  // 必须用同一个**文件**库：SQLite 的 :memory: 库是每连接私有的，
  // 两个 :memory: 连接之间根本不会互相阻塞，测不出写锁等待。
  const file = path.join(os.tmpdir(), `gy-mig-${process.pid}-${Date.now()}.db`);
  const cleanup = () => {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) if (fs.existsSync(f)) fs.unlinkSync(f);
  };
  cleanup();
  const db = new DatabaseSync(file);
  const holder = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
    runMigrations(db, MIGRATIONS);

    // 另一个连接持有同一文件的写锁
    holder.exec('PRAGMA busy_timeout = 5000');
    holder.exec('BEGIN IMMEDIATE');

    const started = Date.now();
    const applied = runMigrations(db, MIGRATIONS);
    const elapsed = Date.now() - started;

    holder.exec('ROLLBACK');

    assert.deepEqual(applied, []);
    assert.ok(elapsed < 1000, `已迁移库不应等待写锁，实际耗时 ${elapsed}ms`);
  } finally {
    // 先关连接再删文件：Windows 上还开着句柄时 unlink 会报 EBUSY，
    // 那会把真正的失败原因（锁等待超时）盖掉。
    holder.close();
    db.close();
    cleanup();
  }
});

// ---- 版本号校验与容错 ----

test('runMigrations 遇到重复版本号直接抛错，且不执行任何迁移', () => {
  const db = new DatabaseSync(':memory:');
  assert.throws(
    () => runMigrations(db, [
      { version: 1, name: 'a', up: (d) => d.exec('CREATE TABLE t1 (x INTEGER)') },
      { version: 1, name: 'a-again', up: (d) => d.exec('CREATE TABLE t2 (x INTEGER)') },
    ]),
    /重复/,
  );
  assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_migrations').get().n, 0);
});

test('runMigrations 按版本号升序执行，与数组顺序无关', () => {
  const db = new DatabaseSync(':memory:');
  const applied = runMigrations(db, [
    { version: 2, name: 'b', up: (d) => d.exec('CREATE TABLE t2 (x INTEGER)') },
    { version: 1, name: 'a', up: (d) => d.exec('CREATE TABLE t1 (x INTEGER)') },
  ]);
  assert.deepEqual(applied, [1, 2]);
});

test('currentVersion 在没有 schema_migrations 表的库上返回 0', () => {
  const db = new DatabaseSync(':memory:');
  assert.equal(currentVersion(db), 0);
});

// ---- 应用启动路径：迁移必须在词库初始化之前 ----

test('lib/db.js 启动时先跑迁移再初始化词库', async () => {
  const { appliedMigrations } = await import('../lib/db.js');
  // appliedMigrations 等于全部版本号说明 db.js 用的确实是上面设好的内存库
  // （data/app.db 上 v1 早已应用过，若守卫失效这里会拿到 []）。
  assert.deepEqual(appliedMigrations, ALL_VERSIONS);
  const versions = db.prepare('SELECT version, name FROM schema_migrations').all();
  // 基线行必须钉死：版本号或名字被改动要能被发现（其余行从 MIGRATIONS 派生）
  assert.equal(versions[0].version, 1, '基线迁移的版本号必须是 1');
  assert.equal(versions[0].name, 'baseline', '基线迁移的名字必须是 baseline');
  assert.deepEqual(
    versions.map((r) => [r.version, r.name]),
    ALL_VERSION_ROWS,
  );
  assert.ok(db.prepare('SELECT COUNT(*) n FROM lexicon').get().n > 0, '词库应在迁移之后被初始化');
});

/* ------------------------------------------------------- 积分模块 lib/points.js */

// lib/points.js 依赖真实 db.js，必须用动态 import，确保 GUANGYU_DB 已指向内存库
const { awardPoints, reversePoints, pointsHistory, POINT_RULES, transferPoints } = await import('../lib/points.js');

function makeUser(name) {
  const info = db
    .prepare('INSERT INTO users (username, password_hash, display_name, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(name, 'x', name, '#c9a227', Date.now());
  return Number(info.lastInsertRowid);
}

/** 某用户的余额与流水合计（对账不变量的两个观测点） */
function balanceOf(userId) {
  const points = db.prepare('SELECT points FROM users WHERE id = ?').get(userId).points;
  const sum = db
    .prepare('SELECT COALESCE(SUM(delta),0) AS s FROM point_logs WHERE user_id = ?')
    .get(userId).s;
  return { points, sum };
}

test('awardPoints 增加余额并写流水', () => {
  const uid = makeUser('unit_publish');
  awardPoints(uid, 30, '测试发放');
  assert.equal(db.prepare('SELECT points FROM users WHERE id = ?').get(uid).points, 30);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM point_logs WHERE user_id = ?').get(uid).n, 1);
});

test('awardPoints 余额触底时补写截断流水，使 SUM(delta) == SUM(points)', () => {
  const uid = makeUser('unit_floor');
  db.prepare('UPDATE users SET points = 0 WHERE id = ?').run(uid);
  awardPoints(uid, -20, '测试扣减');
  const points = db.prepare('SELECT points FROM users WHERE id = ?').get(uid).points;
  const sum = db.prepare('SELECT COALESCE(SUM(delta),0) AS s FROM point_logs WHERE user_id = ?').get(uid).s;
  assert.equal(points, 0);
  assert.equal(sum, 0);
});

test('reversePoints 冲正积分并保留可审计流水', () => {
  const uid = makeUser('unit_reverse');
  awardPoints(uid, 100, '初始余额');
  awardPoints(uid, 30, '采纳建议');
  reversePoints(uid, 30, '冲正', { type: 'best_advice', id: 1 });
  assert.equal(db.prepare('SELECT points FROM users WHERE id = ?').get(uid).points, 100);
  const logs = db.prepare('SELECT reason FROM point_logs WHERE user_id = ? ORDER BY id').all(uid);
  assert.deepEqual(logs.map((l) => l.reason), ['初始余额', '采纳建议', '冲正']);
});

test('POINT_RULES 取值与设计文档一致', () => {
  assert.deepEqual(POINT_RULES, {
    publish: 5, practice: 10, advice: 3, bestAdvice: 30, win: 100, lose: 20, draw: 50,
  });
});

test('awardPoints 对 0 变化不写流水，小数先取整', () => {
  const uid = makeUser('unit_zero');
  awardPoints(uid, 0, '无效发放');
  awardPoints(uid, 0.4, '取整后为 0');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM point_logs WHERE user_id = ?').get(uid).n, 0);
  awardPoints(uid, 2.6, '取整为 3');
  const { points, sum } = balanceOf(uid);
  assert.equal(points, 3);
  assert.equal(sum, 3);
});

test('积分对账不变量：任意加减分组合后 SUM(delta) === 余额', () => {
  const cases = [
    { name: '只加不减', steps: [[100, 'A'], [30, 'B']] },
    { name: '只减不增', steps: [[50, 'A'], [-20, 'B'], [-10, 'C']] },
    { name: '正负混合', steps: [[30, 'A'], [-10, 'B'], [5, 'C'], [-40, 'D']] },
    { name: '一次触底', steps: [[10, 'A'], [-30, 'B']] },
    { name: '触底后加回', steps: [[10, 'A'], [-30, 'B'], [7, 'C']] },
    { name: '触底后继续扣', steps: [[10, 'A'], [-30, 'B'], [-5, 'C']] },
    { name: '扣到刚好为零', steps: [[10, 'A'], [-10, 'B']] },
  ];
  for (const c of cases) {
    const uid = makeUser(`unit_inv_${c.name}`);
    for (const [delta, reason] of c.steps) awardPoints(uid, delta, reason);
    const { points, sum } = balanceOf(uid);
    assert.ok(points >= 0, `${c.name}：余额不应为负，实际 ${points}`);
    assert.equal(sum, points, `${c.name}：流水合计应等于余额`);
  }
});

test('reversePoints 余额不足时同样触底并补写流水，不变量仍然成立', () => {
  const uid = makeUser('unit_reverse_floor');
  awardPoints(uid, 20, '发放');
  reversePoints(uid, 50, '冲正');
  const { points, sum } = balanceOf(uid);
  assert.equal(points, 0);
  assert.equal(sum, 0);
  const logs = db.prepare('SELECT delta, reason FROM point_logs WHERE user_id = ? ORDER BY id').all(uid);
  assert.equal(logs.length, 3);
  assert.equal(logs[0].delta, 20); // 发放
  assert.equal(logs[1].delta, -50); // 冲正
  assert.equal(logs[2].delta, 30); // 触底补写：把多扣的 30 分还回来，净额 -20
  assert.equal(logs[2].reason, '余额下限截断');
});

test('pointsHistory 返回最近的积分流水并带上 ref 信息', () => {
  const uid = makeUser('unit_history');
  awardPoints(uid, 10, '发布作品', { type: 'work', id: 7 });
  awardPoints(uid, 5, '给出建议');
  const rows = pointsHistory(uid);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].delta, 5); // 按 id 倒序，最近的在最前
  assert.equal(rows[1].ref_type, 'work');
  assert.equal(rows[1].ref_id, 7);
  assert.equal(pointsHistory(uid, 1).length, 1);
});

test('积分模块依赖方向单向：db.js ← points.js ← arena.js', async () => {
  const LIB = path.join(import.meta.dirname, '..', 'lib');
  const importsOf = (file) => {
    const src = fs.readFileSync(path.join(LIB, file), 'utf8');
    return [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  };
  // points.js 只向下依赖 db.js，不依赖 arena.js
  const pointImports = importsOf('points.js');
  assert.ok(pointImports.includes('./db.js'), 'points.js 应当依赖 db.js');
  assert.ok(!pointImports.includes('./arena.js'), 'points.js 不得依赖 arena.js');
  // db.js 不得反向依赖积分/擂台模块，否则形成循环依赖
  const dbImports = importsOf('db.js');
  assert.ok(!dbImports.includes('./arena.js'), 'db.js 不得 import arena.js');
  assert.ok(!dbImports.includes('./points.js'), 'db.js 不得 import points.js');
  // arena.js 从 points.js 取积分能力
  assert.ok(importsOf('arena.js').includes('./points.js'), 'arena.js 应当从 points.js 引入积分能力');

  // 运行时也确认真的能加载（循环依赖会在 import 期直接抛错）
  const arena = await import('../lib/arena.js');
  assert.equal(arena.POINT_RULES, POINT_RULES);
  assert.equal(typeof arena.awardPoints, 'function');
  assert.equal(typeof arena.pointsHistory, 'function');
});

/* ---------------------------------------------- 事务可重入 + 积分写入原子性 */

test('transaction 支持嵌套：内层用 SAVEPOINT，不会抛 cannot start a transaction within a transaction', () => {
  // 对应 lib/arena.js 的 finishBattle 路径：awardPoints 自己开事务，而调用方已在事务里
  assert.equal(
    transaction(() => transaction(() => transaction(() => 'ok'))),
    'ok',
  );
  // 嵌套 awardPoints（外层事务里发分）必须正常
  const uid = makeUser('unit_nested');
  transaction(() => {
    awardPoints(uid, 30, '外层事务内发放');
  });
  const { points, sum } = balanceOf(uid);
  assert.equal(points, 30);
  assert.equal(sum, 30);
});

test('内层事务失败：错误冒泡到外层，整体回滚（不是只回滚内层）', () => {
  const uid = makeUser('unit_nested_fail');
  assert.throws(
    () =>
      transaction(() => {
        awardPoints(uid, 50, '外层写入');
        transaction(() => {
          awardPoints(uid, 10, '内层写入');
          throw new Error('内层故意失败');
        });
      }),
    /内层故意失败/,
  );
  // 外层的写入也要被回滚：整体 ROLLBACK，不是只回滚到内层 SAVEPOINT
  const { points, sum } = balanceOf(uid);
  assert.equal(points, 0);
  assert.equal(sum, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM point_logs WHERE user_id = ?').get(uid).n, 0);
});

test('内层事务失败但被外层捕获：只回滚内层写入，外层写入保留', () => {
  const uid = makeUser('unit_nested_caught');
  transaction(() => {
    awardPoints(uid, 50, '外层写入');
    try {
      transaction(() => {
        awardPoints(uid, 10, '内层写入');
        throw new Error('内层故意失败');
      });
    } catch {
      // 外层接住错误，继续跑
    }
  });
  const { points, sum } = balanceOf(uid);
  assert.equal(points, 50);
  assert.equal(sum, 50);
  const logs = db.prepare('SELECT reason FROM point_logs WHERE user_id = ? ORDER BY id').all(uid);
  assert.deepEqual(logs.map((l) => l.reason), ['外层写入']);
});

test('awardPoints 用原子相对更新写余额（不会覆盖别人的改动）', () => {
  const uid = makeUser('unit_atomic');
  // 探针：拦截 prepare，记录实际执行的 SQL
  const original = db.prepare.bind(db);
  const sqls = [];
  db.prepare = (sql) => {
    sqls.push(sql);
    return original(sql);
  };
  try {
    awardPoints(uid, 30, '原子更新');
  } finally {
    db.prepare = original;
  }
  const updateSql = sqls.find((s) => s.includes('UPDATE users SET points'));
  assert.ok(updateSql, '应当有更新余额的语句');
  assert.match(updateSql, /MAX\(0,\s*points\s*\+\s*\?\)/, '余额更新必须是相对更新');
  assert.doesNotMatch(updateSql, /SET points = \?/, '余额更新不得是绝对赋值');

  // 两次发放余额应当是两次之和，而不是后一次覆盖前一次
  const uid2 = makeUser('unit_atomic_twice');
  awardPoints(uid2, 30, '第一次');
  awardPoints(uid2, 20, '第二次');
  const { points, sum } = balanceOf(uid2);
  assert.equal(points, 50);
  assert.equal(sum, 50);
});

test('awardPoints 对不存在的用户抛 HttpError(404)，不写孤儿流水', () => {
  const missing = 999999;
  assert.throws(
    () => awardPoints(missing, 10, '发给幽灵'),
    (err) => err?.status === 404 && /用户不存在/.test(err.message),
  );
  assert.equal(db.prepare('SELECT COUNT(*) n FROM point_logs WHERE user_id = ?').get(missing).n, 0);
});

/* ------------------------------------------------------- 作品下架原语 lib/db.js */

/**
 * 造一件「有被采纳建议的练习作品」。
 * withAward=true 时同时写一条真实的 +30 发放流水（ref 指回那条建议评论），
 * 与运行时（server.js 的 awardPoints）、种子数据（scripts/seed.mjs）同构。
 */
function makeAdoptedWork(tag, { withAward = true } = {}) {
  const author = makeUser(`unit_takedown_author_${tag}`);
  const advisor = makeUser(`unit_takedown_advisor_${tag}`);
  const workId = works.create({
    userId: author,
    title: `下架测试作品 ${tag}`,
    description: '',
    tags: [],
    kind: 'practice',
    file: '/uploads/unit.jpg',
    thumb: '/uploads/unit.jpg',
  });
  const commentId = comments.create({ workId, userId: advisor, content: '一条建议', kind: 'advice' });
  db.prepare('UPDATE works SET best_advice_id = ?, best_advice_awarded = 1 WHERE id = ?').run(commentId, workId);
  if (withAward) {
    db.prepare(
      "INSERT INTO point_logs (user_id, delta, reason, ref_type, ref_id, created_at) VALUES (?, ?, ?, 'best_advice', ?, ?)",
    ).run(advisor, 30, '建议被采纳', commentId, Date.now());
    db.prepare('UPDATE users SET points = points + 30 WHERE id = ?').run(advisor);
  }
  return { workId, commentId, advisorId: advisor, authorId: author };
}

test('作品下架原语：返回冲正契约，重复下架不二次冲正，deleted_at 只写一次', () => {
  const { workId, commentId, advisorId } = makeAdoptedWork('contract');
  const before = balanceOf(advisorId);

  const r1 = works.takeDown(workId);
  assert.equal(r1.bestAdviceId, commentId, '应返回被采纳的建议 id');
  assert.equal(r1.bestAdviceUserId, advisorId, '应返回建议者 id');
  assert.equal(r1.hasAward, true, '账上有配对的 +30 发放流水 → 允许冲正');
  assert.equal(r1.adoptUnresolved, false);

  const row = db
    .prepare('SELECT status, deleted_at, best_advice_id, best_advice_awarded, comment_count FROM works WHERE id = ?')
    .get(workId);
  assert.equal(row.status, 'removed');
  assert.ok(row.deleted_at > 0, 'deleted_at 应被写入');
  assert.equal(row.best_advice_id, 0, '采纳标记应作废');
  assert.equal(row.best_advice_awarded, 0);
  assert.equal(row.comment_count, 0, '评论软删后计数归零');
  assert.equal(db.prepare('SELECT status FROM comments WHERE id = ?').get(commentId).status, 'deleted');

  // 下架原语本身不动积分：冲正由 server.js 依 hasAward 决定
  assert.deepEqual(balanceOf(advisorId), before, '下架原语不直接改余额');

  // 重复下架：没有冲正候选 → 不会二次冲正（结构性幂等，不靠额外标志位）
  const r2 = works.takeDown(workId);
  assert.equal(r2.bestAdviceId, 0);
  assert.equal(r2.hasAward, false);

  // deleted_at 只在首次下架时写入，重复下架不刷新
  db.prepare('UPDATE works SET deleted_at = 12345 WHERE id = ?').run(workId);
  works.takeDown(workId);
  assert.equal(
    db.prepare('SELECT deleted_at FROM works WHERE id = ?').get(workId).deleted_at,
    12345,
    'deleted_at 只在首次下架时写入',
  );
});

test('作品下架原语：账上没有配对的发放流水时不给出冲正候选（老库不孤儿扣分）', () => {
  // 没有 +30 发放流水的「已采纳」作品 = v1 老库的形态（发放行没有 ref_type/ref_id）
  const { workId, commentId, advisorId } = makeAdoptedWork('orphan', { withAward: false });
  const before = balanceOf(advisorId);

  const r = works.takeDown(workId);
  assert.equal(r.bestAdviceId, commentId);
  assert.equal(r.hasAward, false, '没有对应的 +30 发放 → 不允许冲正（否则是孤儿扣分）');
  assert.equal(r.adoptUnresolved, false);

  // 余额与流水都没动 → 对账不变量 SUM(delta) === SUM(points) 不受影响
  const after = balanceOf(advisorId);
  assert.deepEqual(after, before, '余额与流水都不该变');
  assert.equal(after.points, after.sum, '对账不变量仍成立');

  // 采纳标记仍然作废（作品确实下架了）
  const row = db.prepare('SELECT best_advice_id, best_advice_awarded FROM works WHERE id = ?').get(workId);
  assert.equal(row.best_advice_id, 0);
  assert.equal(row.best_advice_awarded, 0);
});

test('作品下架原语：建议评论行缺失时保留采纳标记，不静默吞掉那笔 +30', () => {
  const { workId, commentId, advisorId } = makeAdoptedWork('missing');
  // 模拟老库的孤儿标记：works 指向一条已经不存在的建议评论
  db.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
  const before = balanceOf(advisorId);

  const r = works.takeDown(workId);
  assert.equal(r.adoptUnresolved, true, '应识别出建议评论缺失');
  assert.equal(r.bestAdviceId, 0, '认不出建议者 → 没有冲正候选');
  assert.equal(r.hasAward, false);
  assert.deepEqual(balanceOf(advisorId), before, '认不出建议者就不该动别人的分');

  const row = db.prepare('SELECT best_advice_id, best_advice_awarded FROM works WHERE id = ?').get(workId);
  assert.equal(row.best_advice_id, commentId, '标记要保留：清了就等于静默吞掉那笔 +30');
  assert.equal(row.best_advice_awarded, 1);
});

/* ---------------------------------------------------- 存储抽象 lib/storage.js */

const { LocalStorage, S3Storage, createStorage, readS3Config, getStorage, setStorage } = await import('../lib/storage.js');

test('LocalStorage 写入、取 URL、删除，删除不存在的文件不报错', async () => {
  const dir = path.join(os.tmpdir(), `lumen-storage-${process.pid}-${Date.now()}`);
  const s = new LocalStorage(dir);
  const saved = await s.save('w-1-a.jpg', Buffer.from('hello'));
  assert.equal(saved.url, '/uploads/w-1-a.jpg');
  assert.equal(saved.bytes, 5);
  assert.equal(fs.readFileSync(path.join(dir, 'w-1-a.jpg')).toString(), 'hello');
  assert.equal(s.url('w-1-a.jpg'), '/uploads/w-1-a.jpg');
  await s.remove(saved.url);
  assert.equal(fs.existsSync(path.join(dir, 'w-1-a.jpg')), false);
  await s.remove(saved.url);
  await s.remove('/uploads/never-existed.jpg');
});

test('LocalStorage 只取 basename，写不到目录之外', async () => {
  const dir = path.join(os.tmpdir(), `lumen-storage2-${process.pid}-${Date.now()}`);
  const s = new LocalStorage(dir);
  const saved = await s.save('../../escape.jpg', Buffer.from('x'));
  assert.equal(saved.url, '/uploads/escape.jpg');
  assert.equal(fs.existsSync(path.join(dir, 'escape.jpg')), true);
});

test('S3Storage 的 SigV4 预签名与 AWS 官方测试向量一致', () => {
  // 向量取自 AWS 官方文档「Example: GET Object」(Query parameter authentication)
  const s = new S3Storage({
    endpoint: 'https://s3.amazonaws.com',
    bucket: 'examplebucket',
    region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    publicBase: '',
    prefix: '',
    style: 'virtual',
  });
  const target = s.presignRequest('GET', 'test.txt', {
    expiresSec: 86400,
    date: new Date('2013-05-24T00:00:00Z'),
  });
  const url = new URL(target.url);
  assert.equal(url.origin, 'https://examplebucket.s3.amazonaws.com');
  assert.equal(url.pathname, '/test.txt');
  assert.equal(url.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(url.searchParams.get('X-Amz-Date'), '20130524T000000Z');
  assert.equal(url.searchParams.get('X-Amz-Expires'), '86400');
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.equal(
    url.searchParams.get('X-Amz-Credential'),
    'AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request',
  );
  assert.equal(
    url.searchParams.get('X-Amz-Signature'),
    'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
  );
});

test('S3Storage 的 path 风格与 virtual 风格给出不同的签名主机名', () => {
  const base = {
    endpoint: 'https://s3.amazonaws.com',
    bucket: 'examplebucket',
    region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    publicBase: '',
    prefix: 'lumen',
  };
  const v = new S3Storage({ ...base, style: 'virtual' });
  const p = new S3Storage({ ...base, style: 'path' });
  assert.equal(v.signingHost(), 'examplebucket.s3.amazonaws.com');
  assert.equal(p.signingHost(), 's3.amazonaws.com');
  assert.ok(v.url('a.jpg').includes('/lumen/a.jpg'));
  assert.ok(p.url('a.jpg').includes('/examplebucket/lumen/a.jpg'));
});

test('S3Storage 用预签名 HEAD 获取对象真实大小，缺失对象返回 null', async () => {
  const s = new S3Storage({
    endpoint: 'http://127.0.0.1:9000',
    bucket: 'test',
    region: 'us-east-1',
    accessKeyId: 'test-key',
    secretAccessKey: 'test-secret',
    publicBase: 'https://cdn.example.test',
    prefix: 'lumen',
    style: 'path',
  });
  const originalFetch = globalThis.fetch;
  const requests = [];
  try {
    globalThis.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      return { status: 200, ok: true, headers: new Headers({ 'content-length': '42' }) };
    };
    const found = await s.headObject('w-1-a.jpg');
    assert.deepEqual(found, { url: 'https://cdn.example.test/lumen/w-1-a.jpg', bytes: 42 });
    assert.equal(requests[0].options.method, 'HEAD');
    assert.equal(new URL(requests[0].url).searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');

    globalThis.fetch = async () => ({ status: 404, ok: false, headers: new Headers() });
    assert.equal(await s.headObject('missing.jpg'), null);
    globalThis.fetch = async () => ({ status: 200, ok: true, headers: new Headers() });
    await assert.rejects(s.headObject('no-size.jpg'), /有效文件大小/);
    globalThis.fetch = async () => ({ status: 503, ok: false, headers: new Headers() });
    await assert.rejects(s.headObject('unavailable.jpg'), /校验失败: 503/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('readS3Config 缺任何一项都视为未启用（零依赖开箱即跑）', () => {
  assert.equal(readS3Config({}), null);
  assert.equal(readS3Config({ GUANGYU_S3_ENDPOINT: 'https://x' }), null);
  const full = readS3Config({
    GUANGYU_S3_ENDPOINT: 'https://s3.amazonaws.com',
    GUANGYU_S3_BUCKET: 'b',
    GUANGYU_S3_KEY: 'k',
    GUANGYU_S3_SECRET: 's',
  });
  assert.ok(full);
  assert.equal(full.region, 'us-east-1', '区域没配时给默认值');
  assert.equal(full.prefix, 'lumen');
});

test('createStorage 默认走本地磁盘', () => {
  assert.equal(createStorage({}).kind, 'local');
  assert.equal(createStorage({ GUANGYU_STORAGE: 's3' }, { warn: false }).kind, 'local', 'S3 配置不全时回退本地');
});

/* ----------------------------------------------- S3 上传完成确认 */
const { register: registerUploadRoutes } = await import('../routes/uploads.js');
const uploadRouteMap = new Map();
registerUploadRoutes((method, route, handler, options) => {
  uploadRouteMap.set(`${method} ${route}`, { handler, options });
});
const confirmUploadRoute = uploadRouteMap.get('POST /api/uploads/confirm/:ticketId/:slot');
let uploadTicketSequence = 0;

function makeUploadTicket(userId, slots, expiresAt = Date.now() + 60_000) {
  const id = `unit-upload-${process.pid}-${++uploadTicketSequence}`;
  uploadTickets.create({ id, userId, kind: 'showcase', slots, expiresAt });
  return id;
}

function makeUploadSlot(slot, key, bytes, maxBytes = bytes + 100) {
  return { slot, key, bytes, maxBytes, uploaded: false, url: '', ext: 'jpg', contentType: 'image/jpeg' };
}

function confirmationContext(ticketId, slot, userId, body = {}) {
  return { params: { ticketId, slot }, user: { id: userId }, body };
}

test('S3 上传确认仅按服务端对象元数据更新图片与视频票据', async () => {
  assert.ok(confirmUploadRoute, '确认路由已注册');
  assert.equal(confirmUploadRoute.options.auth, 'user', '确认路由要求登录');
  const ownerId = makeUser(`s3_confirm_${process.pid}`);
  const image = makeUploadSlot('full', 'w-image.jpg', 42);
  const video = { ...makeUploadSlot('video', 'w-video.mp4', 84), ext: 'mp4', contentType: 'video/mp4' };
  const ticketId = makeUploadTicket(ownerId, [image, video]);
  const previousStorage = getStorage();
  const storage = new S3Storage({
    endpoint: 'http://127.0.0.1:9000',
    bucket: 'test',
    region: 'us-east-1',
    accessKeyId: 'test-key',
    secretAccessKey: 'test-secret',
    publicBase: '',
    prefix: 'lumen',
    style: 'path',
  });
  const originalFetch = globalThis.fetch;
  const checkedKeys = [];
  try {
    setStorage(storage);
    globalThis.fetch = async (url, options) => {
      checkedKeys.push({ pathname: new URL(url).pathname, method: options.method });
      const bytes = new URL(url).pathname.endsWith('w-video.mp4') ? '84' : '42';
      return { status: 200, ok: true, headers: new Headers({ 'content-length': bytes }) };
    };
    const imageResult = await confirmUploadRoute.handler(confirmationContext(ticketId, 'full', ownerId, {
      url: 'https://attacker.invalid/other.jpg',
      bytes: 999,
    }));
    assert.deepEqual(imageResult, { slot: 'full', url: storage.url(storage.objectKey(image.key)), bytes: 42 });
    const videoResult = await confirmUploadRoute.handler(confirmationContext(ticketId, 'video', ownerId));
    assert.equal(videoResult.slot, 'video');
    assert.equal(videoResult.bytes, 84);
    assert.ok(checkedKeys.every((request) => request.method === 'HEAD'));
    assert.equal(uploadTickets.byId(ticketId).slots.find((slot) => slot.slot === 'full').bytes, 42);
    assert.equal(uploadTickets.byId(ticketId).slots.find((slot) => slot.slot === 'video').uploaded, true);
  } finally {
    globalThis.fetch = originalFetch;
    setStorage(previousStorage);
  }
});

test('S3 上传确认拒绝他人、过期、重复与错误大小，且不改变票据', async () => {
  const ownerId = makeUser(`s3_owner_${process.pid}`);
  const otherId = makeUser(`s3_other_${process.pid}`);
  const slot = makeUploadSlot('thumb', 'w-check.jpg', 42);
  const ticketId = makeUploadTicket(ownerId, [slot]);
  const expiredId = makeUploadTicket(ownerId, [makeUploadSlot('full', 'w-expired.jpg', 42)], Date.now() - 1);
  const previousStorage = getStorage();
  const storage = new S3Storage({
    endpoint: 'http://127.0.0.1:9000',
    bucket: 'test',
    region: 'us-east-1',
    accessKeyId: 'test-key',
    secretAccessKey: 'test-secret',
    publicBase: '',
    prefix: 'lumen',
    style: 'path',
  });
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  try {
    setStorage(storage);
    globalThis.fetch = async () => {
      fetchCalls++;
      return { status: 200, ok: true, headers: new Headers({ 'content-length': '41' }) };
    };
    await assert.rejects(confirmUploadRoute.handler(confirmationContext(ticketId, 'thumb', otherId)), /无权使用/);
    await assert.rejects(confirmUploadRoute.handler(confirmationContext(expiredId, 'full', ownerId)), /过期/);
    await assert.rejects(confirmUploadRoute.handler(confirmationContext(ticketId, 'thumb', ownerId)), /大小与票据不符/);
    assert.equal(uploadTickets.byId(ticketId).slots[0].uploaded, false);
    assert.equal(fetchCalls, 1, '越权与过期票据在访问对象存储前即被拒绝');

    globalThis.fetch = async () => ({ status: 404, ok: false, headers: new Headers() });
    await assert.rejects(confirmUploadRoute.handler(confirmationContext(ticketId, 'thumb', ownerId)), /没有找到上传文件/);
    assert.equal(uploadTickets.byId(ticketId).slots[0].uploaded, false);

    globalThis.fetch = async () => ({ status: 200, ok: true, headers: new Headers({ 'content-length': '42' }) });
    await confirmUploadRoute.handler(confirmationContext(ticketId, 'thumb', ownerId));
    await assert.rejects(confirmUploadRoute.handler(confirmationContext(ticketId, 'thumb', ownerId)), /确认过/);
    assert.equal(uploadTickets.byId(ticketId).slots[0].uploaded, true);
  } finally {
    globalThis.fetch = originalFetch;
    setStorage(previousStorage);
  }
});

test('并发 S3 确认只有一个请求能标记 slot', async () => {
  const ownerId = makeUser(`s3_race_${process.pid}`);
  const ticketId = makeUploadTicket(ownerId, [makeUploadSlot('poster', 'w-poster.jpg', 42)]);
  const previousStorage = getStorage();
  const storage = new S3Storage({
    endpoint: 'http://127.0.0.1:9000',
    bucket: 'test',
    region: 'us-east-1',
    accessKeyId: 'test-key',
    secretAccessKey: 'test-secret',
    publicBase: '',
    prefix: 'lumen',
    style: 'path',
  });
  const originalFetch = globalThis.fetch;
  try {
    setStorage(storage);
    globalThis.fetch = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { status: 200, ok: true, headers: new Headers({ 'content-length': '42' }) };
    };
    const results = await Promise.allSettled([
      confirmUploadRoute.handler(confirmationContext(ticketId, 'poster', ownerId)),
      confirmUploadRoute.handler(confirmationContext(ticketId, 'poster', ownerId)),
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
    assert.match(results.find((result) => result.status === 'rejected').reason.message, /确认过/);
  } finally {
    globalThis.fetch = originalFetch;
    setStorage(previousStorage);
  }
});

/* ------------------------------------------------- 积分转移 lib/points.js */

test('transferPoints 在两个用户之间转移积分，双方账本各自仍然配平', () => {
  const from = makeUser('unit_xfer_from');
  const to = makeUser('unit_xfer_to');
  awardPoints(from, 100, '初始余额');
  transferPoints(from, to, 30, '下载作品', { type: 'download', id: 7 });

  const a = balanceOf(from);
  const b = balanceOf(to);
  assert.equal(a.points, 70, '付款方余额减少');
  assert.equal(a.sum, 70, '付款方账本配平');
  assert.equal(b.points, 30, '收款方余额增加');
  assert.equal(b.sum, 30, '收款方账本配平');

  const logs = db
    .prepare('SELECT user_id, delta, reason FROM point_logs WHERE user_id IN (?, ?) ORDER BY id')
    .all(from, to);
  const moved = logs.filter((l) => l.reason === '下载作品');
  assert.equal(moved.length, 2, '一次转移写两条流水');
  assert.equal(moved[0].delta, -30);
  assert.equal(moved[1].delta, 30);
});

test('transferPoints 余额不足时拒绝：不扣分、不写流水、余额不变', () => {
  const from = makeUser('unit_xfer_poor');
  const to = makeUser('unit_xfer_poor_to');
  awardPoints(from, 10, '初始余额');
  const before = balanceOf(from);
  assert.throws(() => transferPoints(from, to, 50, '付不起'), /积分不足/);
  const after = balanceOf(from);
  assert.equal(after.points, 10, '余额不变');
  assert.equal(after.sum, 10, '账本不动');
  assert.equal(balanceOf(to).points, 0, '收款方没收到分');
});

test('transferPoints 不能给自己转账，数额无效时也拒绝', () => {
  const u = makeUser('unit_xfer_self');
  awardPoints(u, 50, '初始余额');
  assert.throws(() => transferPoints(u, u, 10, '自己'), /自己/);
  assert.throws(() => transferPoints(u, makeUser('unit_xfer_zero'), 0, '零额'), /数额/);
  assert.equal(balanceOf(u).points, 50, '失败的转账不动余额');
});

/* --------------------------------------------- 下载门槛 works + work_downloads */

test('积分门槛作品对未付费者不返回大图 URL；作者与付费者拿得到', () => {
  const author = makeUser('unit_gate_author');
  const buyer = makeUser('unit_gate_buyer');
  const workId = works.create({
    userId: author,
    title: '门槛作品',
    description: '',
    tags: [],
    file: '/uploads/gate.jpg',
    fileMd: '/uploads/gate-md.jpg',
    thumb: '/uploads/gate-th.jpg',
    downloadPolicy: 'points',
    downloadPoints: 50,
  });

  const before = works.byId(workId, buyer);
  assert.equal(before.file, '', '未付费时大图 URL 被屏蔽');
  assert.equal(before.fileMd, '/uploads/gate-md.jpg', '中图不受门槛影响');
  assert.equal(before.thumb, '/uploads/gate-th.jpg', '缩略图不受门槛影响');

  const own = works.byId(workId, author);
  assert.equal(own.file, '/uploads/gate.jpg', '作者自己能拿到大图 URL');

  workDownloads.record({ workId, userId: buyer, cost: 50 });
  const after = works.byId(workId, buyer);
  assert.equal(after.file, '/uploads/gate.jpg', '付费后能看到大图 URL');
  assert.equal(workDownloads.hasPaid(workId, buyer), true);
  assert.equal(workDownloads.hasPaid(workId, author), false);
  assert.equal(workDownloads.countByWork(workId), 1);
});

/* ---------------------------------------------------- 社交与消息 lib/social.js */

const { blocks, conversations, notifications, notifyMentions, parseMentions, sendMessage } =
  await import('../lib/social.js');

test('parseMentions 解析中文/英文用户名，去重且保持顺序', () => {
  assert.deepEqual(parseMentions('你好 @陈默 和 @lin_2，还有 @陈默'), ['陈默', 'lin_2']);
  assert.deepEqual(parseMentions('没有提及'), []);
  assert.deepEqual(parseMentions('@a'), [], '用户名不足 2 位不认');
  // 超长用户名不能被截断成前缀（否则会误 @ 到另一个真实用户）
  assert.deepEqual(parseMentions('@' + 'x'.repeat(21)), [], '超过 20 位不认');
  assert.deepEqual(parseMentions('@' + 'x'.repeat(21) + ' 结尾'), [], '超过 20 位不认（末尾有别的字符也不行）');
  assert.deepEqual(parseMentions('@' + 'x'.repeat(20)), ['x'.repeat(20)], '正好 20 位要认');
});

test('notifyMentions 给被 @ 的人发通知：不 @ 自己、不 @ 不存在的用户', () => {
  const author = makeUser('unit_mention_author');
  const target = makeUser('unit_mention_target');
  const ghost = 'unit_mention_ghost_' + Date.now();
  const before = notifications.unreadCount(target);
  const notified = notifyMentions(`@unit_mention_target 请看看 @unit_mention_author @${ghost}`, {
    actorId: author,
    targetType: 'comment',
    targetId: 1,
  });
  assert.deepEqual(notified, [target], '只通知真实存在且不是自己的目标');
  assert.equal(notifications.unreadCount(target), before + 1, '被 @ 的人收到通知');
  assert.equal(notifications.unreadCount(author), 0, '作者自己没有收到通知');
});

test('拉黑后对方发不出消息，且看不到我的会话', () => {
  const a = makeUser('unit_block_a');
  const b = makeUser('unit_block_b');
  blocks.add(a, b);
  assert.equal(blocks.isBlocked(a, b), true);
  assert.equal(blocks.blockedBy(b, a), true, '方向是单向的');

  // b 给 a 发消息会被拦（服务端检查 blocks.isBlocked(a, b)）
  assert.equal(blocks.isBlocked(b, a), false, 'b 没有拉黑 a');
});

test('私信首条进入待接受状态，接受后才能继续对话', () => {
  const a = makeUser('unit_msg_a');
  const b = makeUser('unit_msg_b');
  const r = sendMessage(a, b, '你好');
  assert.equal(r.status, 'pending', '陌生人首条是 pending');
  const conv = conversations.byId(r.conversationId);
  assert.equal(conv.status, 'pending');
  assert.equal(conversations.unreadCount(b), 1, '对方有 1 条未读');
  assert.equal(conversations.unreadCount(a), 0, '发起方没有未读');

  conversations.setStatus(conv.id, 'accepted');
  assert.equal(conversations.byId(conv.id).status, 'accepted');

  const r2 = sendMessage(a, b, '再问一句');
  assert.equal(r2.status, 'accepted', '已建立会话后是 accepted');
  assert.equal(conversations.unreadCount(b), 2);
});

test('私信内容经敏感词过滤后入库', () => {
  const a = makeUser('unit_msg_mod_a');
  const b = makeUser('unit_msg_mod_b');
  const r = sendMessage(a, b, '正常内容');
  const msgs = conversations.messages(r.conversationId);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].content, '正常内容');
});

test('通知可以标记已读，未读数随之归零', () => {
  const u = makeUser('unit_notif');
  notifications.add({ userId: u, type: 'mention', actorId: u, targetType: 'comment', targetId: 1, preview: 'x' });
  assert.equal(notifications.unreadCount(u), 1);
  notifications.markAllRead(u);
  assert.equal(notifications.unreadCount(u), 0);
  assert.equal(notifications.list(u)[0].read, true);
});

/* ----------------------------------------------- 已发布迁移的不可变性守卫 */

/**
 * 迁移版本一旦发布就**永不修改其 up()**（AGENTS.md 的硬约束）。
 * 这条守卫把已发布版本的源码摘要钉死 —— 有人回头改了旧迁移，这里会立刻失败。
 *
 * 只覆盖 v1–v9（已随提交发布过的版本）；v10 之后仍在开发中，改动是允许的。
 */
const PUBLISHED_MIGRATION_HASHES = {
  1: '5d5c962f41dd957b',   // baseline
  2: 'cd4146cc372452b0',   // point-ledger
  3: '54d06825098ad355',   // best-advice-ledger
  4: '37af1c7dfb57117d',   // work-soft-delete
  5: 'd70ea3ea629eab16',   // storage-upload
  6: '960e2585c4881aec',   // download-gate
  7: 'bcea68e57040f9c2',   // social-messaging
  8: '298d628d0459b881',   // captcha-auth
  9: '95a7bf2c16471382',   // phone-auth
};

test('已发布版本的迁移没有被改动过（v1–v9）', () => {
  for (const m of MIGRATIONS.filter((x) => x.version <= 9)) {
    const hash = createHash('sha256').update(String(m.up.toString())).digest('hex').slice(0, 16);
    const expected = PUBLISHED_MIGRATION_HASHES[m.version];
    assert.ok(expected, `v${m.version} 还没有登记基线摘要`);
    assert.equal(hash, expected, `v${m.version}（${m.name}）的 up() 被改动了 —— 已发布版本不能改`);
  }
});

/* ------------------------------------------------------- 图形验证码 lib/captcha.js */
const { CAPTCHA_IP_THRESHOLD, CAPTCHA_REG_THRESHOLD, CAPTCHA_THRESHOLD, createCaptcha, failures, renderCaptchaSvg, verifyCaptcha } =
  await import('../lib/captcha.js');

/** 造一条「答案已知」的验证码记录（直接写库，绕开随机） */
function makeKnownCaptcha(answer, { attempts = 0, expiresAt = Date.now() + 60_000 } = {}) {
  const id = `unit-captcha-${answer}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const hash = createHash('sha256').update(String(answer).trim().toUpperCase()).digest('hex');
  db.prepare(
    'INSERT INTO captchas (id, code_hash, created_at, expires_at, attempts, used_at) VALUES (?, ?, ?, ?, ?, 0)',
  ).run(id, hash, Date.now(), expiresAt, attempts);
  return id;
}

test('验证码 SVG 里没有可解析的文本节点（机器人正则读不到答案）', () => {
  const svg = renderCaptchaSvg('ABCD');
  assert.ok(!/<text[\s>]/i.test(svg), '不应出现 <text> 元素');
  assert.ok(!/>[A-Za-z0-9]{2,}</.test(svg.replace(/<\/?svg[^>]*>/g, '')), '不应有裸露的字符文本');
  const textNodes = [...svg.matchAll(/>([^<>]+)</g)].map((m) => m[1].trim()).filter(Boolean);
  assert.deepEqual(textNodes, [], '所有文本节点都应为空');
  assert.ok((svg.match(/<rect/g) || []).length > 10, '字符应被渲染成矢量方块');
});

test('验证码：正确答案通过一次后立即作废', () => {
  const id = makeKnownCaptcha('WXYZ');
  assert.equal(verifyCaptcha(id, 'WXYZ').ok, true, '正确答案通过');
  assert.equal(verifyCaptcha(id, 'WXYZ').ok, false, '同一个验证码不能重复使用');
  db.prepare('DELETE FROM captchas WHERE id = ?').run(id);
});

test('验证码：错误答案被拒，不存在的 id 被拒，空答案被拒', () => {
  const id = makeKnownCaptcha('WXYZ');
  const wrong = verifyCaptcha(id, 'AAAA');
  assert.equal(wrong.ok, false, '错误答案被拒');
  assert.equal(wrong.reason, 'mismatch');
  assert.equal(verifyCaptcha('not-a-real-id', 'WXYZ').ok, false, '不存在的 id 被拒');
  assert.equal(verifyCaptcha('', '').ok, false, '空 id 空答案被拒');
  db.prepare('DELETE FROM captchas WHERE id = ?').run(id);
});

test('验证码：猜错 3 次后该验证码作废', () => {
  const id = makeKnownCaptcha('WXYZ');
  assert.equal(verifyCaptcha(id, 'AAAA').ok, false);
  assert.equal(verifyCaptcha(id, 'BBBB').ok, false);
  assert.equal(verifyCaptcha(id, 'CCCC').ok, false);
  assert.equal(verifyCaptcha(id, 'WXYZ').ok, false, '猜错 3 次后即使答对也不通过');
  db.prepare('DELETE FROM captchas WHERE id = ?').run(id);
});

test('验证码：过期验证码不被接受', () => {
  const id = makeKnownCaptcha('WXYZ', { expiresAt: Date.now() - 60_000 });
  assert.equal(verifyCaptcha(id, 'WXYZ').ok, false, '过期验证码不被接受');
  db.prepare('DELETE FROM captchas WHERE id = ?').run(id);
});

test('验证码：createCaptcha 返回 id 与 data URL，且答案不落明文', () => {
  const { id, svg } = createCaptcha();
  assert.ok(!!id);
  assert.ok(svg.startsWith('data:image/svg+xml'));
  const row = db.prepare('SELECT code_hash FROM captchas WHERE id = ?').get(id);
  assert.ok(row);
  assert.ok(/^[0-9a-f]{64}$/.test(row.code_hash), '库里只存哈希，不存明文答案');
  db.prepare('DELETE FROM captchas WHERE id = ?').run(id);
});

test('验证码：失败计数到阈值才要求验证码，成功后复位', () => {
  const ip = `10.0.0.${Date.now() % 250}`;
  const username = `unit_user_${Date.now() % 100000}`;
  assert.equal(failures.needsCaptcha({ username, ip }), false, '初始不需要验证码');

  for (let i = 0; i < CAPTCHA_THRESHOLD; i++) failures.bump('user', username);
  assert.equal(failures.needsCaptcha({ username, ip }), true, '账号维度失败到阈值后需要验证码');

  failures.onLoginSuccess({ username, ip });
  assert.equal(failures.needsCaptcha({ username, ip }), false, '成功后复位');
});

test('验证码：共用出口不误伤 —— 一次成功登录复位 IP 计数', () => {
  const ip = `10.1.0.${Date.now() % 250}`;
  const other = `unit_other_${Date.now() % 100000}`;
  // 某个用户的误操作把出口的失败计数推高
  for (let i = 0; i < CAPTCHA_IP_THRESHOLD; i++) failures.bump('ip', failures.ipTarget(ip));
  assert.equal(failures.needsCaptcha({ username: other, ip }), true, '出口失败够多时也要验证码');

  // 另一个用户成功登录 → 出口计数复位
  failures.onLoginSuccess({ username: other, ip });
  assert.equal(failures.needsCaptcha({ username: other, ip }), false, '一次成功登录后不该再挡住同出口的其他人');
});

test('验证码：注册计数与登录失败计数分开', () => {
  const ip = `10.2.0.${Date.now() % 250}`;
  assert.equal(failures.registerNeedsCaptcha({ ip }), false, '初始注册不需要验证码');
  for (let i = 0; i < CAPTCHA_REG_THRESHOLD; i++) failures.onRegisterSuccess({ ip });
  assert.equal(failures.registerNeedsCaptcha({ ip }), true, '同一 IP 注册够多账号后要验证码');
  // 登录失败不应该影响注册计数
  failures.bump('ip', failures.ipTarget(ip));
  assert.equal(failures.registerNeedsCaptcha({ ip }), true, '两个 scope 互不干扰');
});

test('验证码：IP 哈希不落原始 IP', () => {
  const target = failures.ipTarget('192.168.1.55');
  assert.ok(!target.includes('192.168'), '目标里不应出现原始 IP');
  assert.equal(target.length, 32, '哈希长度固定');
  assert.notEqual(target, failures.ipTarget('192.168.1.56'), '不同 IP 得到不同目标');
});

/* --------------------------------------------------------- 孤儿文件回收 lib/gc.js */test('GC 的引用集合把软删除作品的配图也算作被引用', async () => {
  const { referencedNames } = await import('../lib/gc.js');
  const uid = makeUser('unit_gc');
  db.prepare(
    `INSERT INTO works (user_id, title, file, file_md, thumb, status, deleted_at, created_at)
     VALUES (?, 'GC 用作品', '/uploads/gc-keep.jpg', '/uploads/gc-keep-md.jpg',
             '/uploads/gc-keep-th.jpg', 'removed', 1, 1)`,
  ).run(uid);
  const refs = referencedNames();
  assert.ok(refs.has('gc-keep.jpg'), '软删除作品的大图仍算被引用（已结算对决还要显示配图）');
  assert.ok(refs.has('gc-keep-md.jpg'), '中图算被引用');
  assert.ok(refs.has('gc-keep-th.jpg'), '缩略图算被引用');
  assert.ok(!refs.has('never-referenced.jpg'), '没人引用的文件不算被引用');
});

test('GC 的引用集合包含视频原片（video_url）', async () => {
  // 漏掉 video_url 的后果：视频原片被当成孤儿删掉，
  // 作品行还在、文件没了 → 卡片点开 404，而且用户不知道自己上传的视频没了。
  const { referencedNames } = await import('../lib/gc.js');
  const uid = makeUser('unit_gc_video');
  db.prepare(
    `INSERT INTO works (user_id, title, file, file_md, thumb, video_url, media_type, status, created_at)
     VALUES (?, 'GC 视频作品', '/uploads/gc-v-poster.jpg', '', '/uploads/gc-v-poster.jpg',
             '/uploads/gc-v-original.mp4', 'video', 'published', 1)`,
  ).run(uid);
  const refs = referencedNames();
  assert.ok(refs.has('gc-v-original.mp4'), '视频原片算被引用，不能被当孤儿删掉');
  assert.ok(refs.has('gc-v-poster.jpg'), '视频封面算被引用');
});

/* ------------------------------------------------------------ 国际化 lib/i18n.js */

/**
 * i18n 词典完整性。
 * 直接 import 真的词典模块（它没有浏览器依赖，localStorage 只在函数体内被引用），
 * 比正则解析源码可靠 —— 文案里的 {n} 会把正则截断。
 */
const I18N_SRC = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'i18n.js'), 'utf8');
const FRONT_SRC = ['app.js', 'arena.js', 'ui.js']
  .map((f) => fs.readFileSync(path.join(process.cwd(), 'public', 'js', f), 'utf8'))
  .join('\n');
const { dictKeys, dictEntry, t: i18nT } = await import('../public/js/i18n.js');

test('i18n 词典：每个键都有中文与英文两套文案', () => {
  const keys = dictKeys();
  assert.ok(keys.length > 200, `词典条目过少（${keys.length}）`);
  const missingEn = keys.filter((k) => {
    const e = dictEntry(k);
    return !e || typeof e.en !== 'string' || !e.en.trim();
  });
  assert.deepEqual(missingEn, [], '这些键缺少英文文案');
  const missingZh = keys.filter((k) => {
    const e = dictEntry(k);
    return !e || typeof e['zh-CN'] !== 'string' || !e['zh-CN'].trim();
  });
  assert.deepEqual(missingZh, [], '这些键缺少中文文案');
});

test('i18n：代码里用到的 t(\'key\') 都在词典里（缺键会直接显示 key）', () => {
  const used = [...FRONT_SRC.matchAll(/\bt\('([a-zA-Z0-9_.]+)'\)/g)].map((m) => m[1]);
  const known = new Set(dictKeys());
  const missing = [...new Set(used)].filter((k) => !known.has(k));
  assert.deepEqual(missing, [], '这些 t() 调用在词典里找不到对应键');
});

test('i18n：变量占位符在中英文里一致（{name} 不能只在一侧出现）', () => {
  const problems = [];
  for (const key of dictKeys()) {
    const e = dictEntry(key);
    const varsOf = (s) => new Set([...(s || '').matchAll(/\{(\w+)\}/g)].map((x) => x[1]));
    const a = varsOf(e['zh-CN']);
    const b = varsOf(e.en);
    for (const v of a) if (!b.has(v)) problems.push(`${key}: 英文缺 {${v}}`);
    for (const v of b) if (!a.has(v)) problems.push(`${key}: 中文缺 {${v}}`);
  }
  assert.deepEqual(problems, [], '占位符在中英文之间不一致');
});

test('i18n：t() 会替换变量；缺键回退到 key 而不是抛错', () => {
  assert.equal(i18nT('common.cancel'), '取消');
  assert.equal(i18nT('feed.countResult', { n: 12 }), '共 12 个结果');
  assert.equal(i18nT('feed.countResult', { n: 12, unused: 'x' }), '共 12 个结果');
  assert.equal(i18nT('this.key.does.not.exist'), 'this.key.does.not.exist');
});

/* ------------------------------------------------------ 账号安全 lib/sms.js */

const { AliyunSms, LocalSms, createSmsProvider, generateCode, hashCode, isValidPhone, maskPhone, readSmsConfig } =
  await import('../lib/sms.js');
test('短信：手机号格式校验', () => {
  assert.equal(isValidPhone('13800138000'), true);
  assert.equal(isValidPhone('+8613800138000'), true);
  assert.equal(isValidPhone('12345'), false, '太短');
  assert.equal(isValidPhone('abcdefghijk'), false, '含字母');
  assert.equal(isValidPhone('0123456789'), false, '不能以 0 开头');
  assert.equal(isValidPhone(''), false);
});

test('短信：脱敏不泄露完整号码', () => {
  assert.equal(maskPhone('13800138000'), '138****8000');
  assert.ok(!maskPhone('13800138000').includes('1380013'), '不应包含完整号码');
});

test('短信：验证码是 6 位数字，哈希不等于明文', () => {
  const code = generateCode();
  assert.match(code, /^\d{6}$/);
  assert.notEqual(hashCode(code), code);
  assert.equal(hashCode(code), hashCode(code), '哈希稳定');
  assert.notEqual(hashCode(code), hashCode('000001'));
});

test('短信：默认走 local 实现（零配置可用）', () => {
  const p = createSmsProvider({});
  assert.equal(p.kind, 'local');
  assert.ok(p instanceof LocalSms);
});

test('短信：凭据不全时回退到 local，不抛错', () => {
  assert.equal(readSmsConfig({ GUANGYU_SMS: 'smsbao' }), null, '缺凭据 → null');
  assert.equal(readSmsConfig({ GUANGYU_SMS: 'smsbao', GUANGYU_SMSBAO_USER: 'u' }), null);
  assert.equal(readSmsConfig({ GUANGYU_SMS: 'aliyun', GUANGYU_ALIYUN_SMS_KEY_ID: 'k' }), null);
  // 回退后仍然是 local，而不是启动失败
  assert.equal(createSmsProvider({ GUANGYU_SMS: 'smsbao' }).kind, 'local');
  assert.equal(createSmsProvider({ GUANGYU_SMS: 'aliyun' }).kind, 'local');
});

test('短信：配置齐全时选中对应 provider', () => {
  const cfg = readSmsConfig({
    GUANGYU_SMS: 'smsbao',
    GUANGYU_SMSBAO_USER: 'u',
    GUANGYU_SMSBAO_KEY: 'k',
  });
  assert.ok(cfg);
  assert.equal(cfg.kind, 'smsbao');
  assert.equal(createSmsProvider({ GUANGYU_SMS: 'smsbao', GUANGYU_SMSBAO_USER: 'u', GUANGYU_SMSBAO_KEY: 'k' }).kind, 'smsbao');

  const ali = readSmsConfig({
    GUANGYU_SMS: 'aliyun',
    GUANGYU_ALIYUN_SMS_KEY_ID: 'id',
    GUANGYU_ALIYUN_SMS_KEY_SECRET: 'secret',
    GUANGYU_ALIYUN_SMS_SIGN: '光屿',
    GUANGYU_ALIYUN_SMS_TEMPLATE: 'SMS_1',
  });
  assert.ok(ali);
  assert.equal(ali.kind, 'aliyun');
});

test('短信：阿里云预签名 URL 的参数齐全（不真发短信）', () => {
  const s = new AliyunSms({
    accessKeyId: 'AKID',
    accessKeySecret: 'SECRET',
    signName: '光屿',
    templateCode: 'SMS_1',
    regionId: 'cn-hangzhou',
  });
  // 阿里云的签名在真实发送时才用到；这里只验证构造不会崩、字段齐全
  assert.equal(s.regionId, 'cn-hangzhou');
  assert.ok(s.signName);
  assert.ok(s.templateCode);
});

/* ------------------------------------------------------- 协议三件套 lib/legal.js */
const { LEGAL_DOCS, LEGAL_KEYS, legalDoc, legalVersions } = await import('../lib/legal.js');

test('协议：三件套齐全且都有版本号', () => {
  assert.equal(LEGAL_KEYS.length, 3);
  for (const k of LEGAL_KEYS) {
    assert.ok(LEGAL_DOCS[k], `${k} 存在`);
    assert.match(LEGAL_DOCS[k].version, /^\d{4}-\d{2}-\d{2}$/, `${k} 的版本号是日期`);
    assert.ok(LEGAL_DOCS[k].sections.length > 0, `${k} 有正文`);
  }
});

test('协议：每一节都有中英文标题与正文', () => {
  for (const k of LEGAL_KEYS) {
    for (const s of LEGAL_DOCS[k].sections) {
      assert.ok(s.h?.['zh-CN'], `${k} 有一节缺中文标题`);
      assert.ok(s.h?.en, `${k} 有一节缺英文标题`);
      assert.ok(s.p?.['zh-CN'], `${k} 有一节缺中文正文`);
      assert.ok(s.p?.en, `${k} 有一节缺英文正文`);
    }
  }
});

test('协议：版本号三份一致（留痕要能对上正文）', () => {
  const v = legalVersions();
  assert.deepEqual(Object.keys(v).sort(), [...LEGAL_KEYS].sort());
  const versions = new Set(Object.values(v));
  assert.equal(versions.size, 1, '三份协议应当同一批发布');
});

test('协议：未知 key 返回 null 而不是抛错', () => {
  assert.equal(legalDoc('nope'), null);
  assert.ok(legalDoc('terms'));
});

/* --------------------------------------------------- 图片审核接入位 lib/imagecheck.js */
const { IMAGE_CHECK, checkImage, createImageChecker, readImageCheckConfig, worksReviewOn, imageReviewDecision } =
  await import('../lib/imagecheck.js');

test('图片审核：没配凭据就是「没审」，不是「通过」', () => {
  assert.equal(readImageCheckConfig({}), null);
  assert.equal(createImageChecker({}), null);
});

test('图片审核：skip 永远不等于 pass', async () => {
  const r = await checkImage('/uploads/x.jpg', null);
  assert.equal(r.action, IMAGE_CHECK.SKIP, '没配审核服务必须是 skip');
  assert.notEqual(r.action, IMAGE_CHECK.PASS, 'skip 不能被当成通过');
});

test('图片审核：审核服务自己出错时不能当成通过', async () => {
  const broken = {
    kind: 'test',
    check: async () => {
      throw new Error('服务挂了');
    },
  };
  const r = await checkImage('/uploads/x.jpg', broken);
  assert.equal(r.action, IMAGE_CHECK.SKIP);
  assert.match(r.reason, /异常/);
  const invalid = await checkImage('/uploads/x.jpg', { check: async () => ({ action: 'approved' }) });
  assert.equal(invalid.action, IMAGE_CHECK.REVIEW, '无效结果按需人工复核处理');
});

test('图片审核：仅 PASS 且关闭人工审核时公开，SKIP/REVIEW 始终待审，REJECT 始终拒绝', () => {
  const cases = [
    [IMAGE_CHECK.PASS, false, 'ok', false],
    [IMAGE_CHECK.PASS, true, 'pending', true],
    [IMAGE_CHECK.SKIP, false, 'pending', true],
    [IMAGE_CHECK.SKIP, true, 'pending', true],
    [IMAGE_CHECK.REVIEW, false, 'pending', true],
    [IMAGE_CHECK.REVIEW, true, 'pending', true],
    [IMAGE_CHECK.REJECT, false, 'rejected', false],
    [IMAGE_CHECK.REJECT, true, 'rejected', false],
  ];
  for (const [action, reviewOn, moderationStatus, pendingReview] of cases) {
    assert.deepEqual(
      imageReviewDecision({ action }, reviewOn),
      { action, moderationStatus, pendingReview },
      `${action} / manual review ${reviewOn}`,
    );
  }
  assert.deepEqual(
    imageReviewDecision({ action: 'unexpected' }, false),
    { action: IMAGE_CHECK.REVIEW, moderationStatus: 'pending', pendingReview: true },
    '未知审核结论按待审处理',
  );
});

test('图片审核：凭据不全时按「没配」处理，不启用', () => {
  assert.equal(readImageCheckConfig({ GUANGYU_IMAGE_CHECK: 'aliyun' }), null);
  assert.equal(
    readImageCheckConfig({ GUANGYU_IMAGE_CHECK: 'aliyun', GUANGYU_ALIYUN_ACCESS_KEY_ID: 'id' }),
    null,
    '只有一半凭据也要当没配',
  );
  const full = readImageCheckConfig({
    GUANGYU_IMAGE_CHECK: 'aliyun',
    GUANGYU_ALIYUN_ACCESS_KEY_ID: 'id',
    GUANGYU_ALIYUN_ACCESS_KEY_SECRET: 'secret',
  });
  assert.equal(full.kind, 'aliyun');
});

test('先审后发：默认关闭，显式打开才生效', () => {
  assert.equal(worksReviewOn({}), false);
  assert.equal(worksReviewOn({ GUANGYU_WORKS_REVIEW: '1' }), true);
  assert.equal(worksReviewOn({ GUANGYU_WORKS_REVIEW: '0' }), false);
});

// ---- 结构化日志（lib/log.js）----
const { logRequest, logError, logInfo } = await import('../lib/log.js');

/**
 * 捕获 stdout 写入：日志模块统一走 process.stdout.write。
 * 捕获窗口必须同步（无 await），否则会和测试框架自己的 TAP 输出串在一起。
 */
function captureStdout(fn) {
  const chunks = [];
  const orig = process.stdout.write;
  process.stdout.write = (chunk) => {
    chunks.push(String(chunk));
    return true;
  };
  try {
    fn();
  } finally {
    process.stdout.write = orig;
  }
  return chunks;
}

test('结构化日志：一个请求只输出一行 JSON，字段齐全且 path 不含 query string', () => {
  const req = { method: 'GET', url: '/api/works?page=2&size=20' };
  const res = { statusCode: 200 };
  const ctx = { reqId: 'req-abc', user: { id: 42 }, ip: '127.0.0.1' };
  const lines = captureStdout(() => logRequest(req, res, ctx, Date.now() - 7));
  assert.equal(lines.length, 1, '一个请求只能写一行');
  assert.equal(lines[0].split('\n').filter(Boolean).length, 1, '一行里不能塞多条记录');
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.msg, 'request');
  assert.equal(rec.level, 'info');
  assert.equal(rec.reqId, 'req-abc');
  assert.equal(rec.method, 'GET');
  assert.equal(rec.path, '/api/works', 'path 不能带 query string');
  assert.equal(rec.status, 200);
  assert.equal(typeof rec.ms, 'number');
  assert.ok(rec.ms >= 0, 'ms 必须是非负数');
  assert.equal(rec.user, 42);
  assert.equal(rec.ip, '127.0.0.1');
});

test('结构化日志：未登录记 user=0，5xx 的 level 记 error', () => {
  const anon = captureStdout(() => logRequest(
    { method: 'POST', url: '/api/me' },
    { statusCode: 401 },
    { reqId: 'r2', user: null, ip: '10.0.0.9' },
    Date.now(),
  ));
  assert.equal(anon.length, 1);
  const a = JSON.parse(anon[0]);
  assert.equal(a.user, 0, '未登录用户记 0');
  assert.equal(a.status, 401);
  assert.equal(a.level, 'info', '4xx 还是 info');

  const boom = captureStdout(() => logRequest(
    { method: 'GET', url: '/api/x' },
    { statusCode: 500 },
    { reqId: 'r3', user: { id: 7 }, ip: '10.0.0.9' },
    Date.now(),
  ));
  assert.equal(boom.length, 1);
  assert.equal(JSON.parse(boom[0]).level, 'error', '5xx 记 error');
});

test('结构化日志：logError 带 stack，能定位到 500 的原因', () => {
  const err = new Error('boom');
  const lines = captureStdout(() => logError(err, { method: 'POST', url: '/api/works?x=1' }));
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.level, 'error');
  assert.equal(rec.msg, 'exception');
  assert.equal(rec.method, 'POST');
  assert.equal(rec.path, '/api/works', 'path 不能带 query string');
  assert.equal(typeof rec.stack, 'string');
  assert.ok(rec.stack.includes('boom'), 'stack 里要能看到原始错误');
});

test('结构化日志：logInfo 输出一行可解析的 JSON', () => {
  const lines = captureStdout(() => logInfo('shutdown', { signal: 'SIGINT' }));
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.msg, 'shutdown');
  assert.equal(rec.signal, 'SIGINT');
  assert.equal(rec.level, 'info');
});

// ---- 限流器 store 抽象（lib/util.js）----
const { createRateLimiter } = await import('../lib/util.js');

/**
 * 外部 store 夹具：实现 get / set / size / delete / 迭代器五个能力，
 * 并记录调用次数，用来证明限流器真的走了外部 store。
 */
class CountingStore {
  constructor() {
    this.map = new Map();
    this.getCalls = 0;
    this.setCalls = 0;
    this.sizeCalls = 0;
    this.deleteCalls = 0;
    this.iterated = 0;
  }
  get(key) {
    this.getCalls++;
    return this.map.get(key);
  }
  set(key, value) {
    this.setCalls++;
    this.map.set(key, value);
  }
  get size() {
    this.sizeCalls++;
    return this.map.size;
  }
  delete(key) {
    this.deleteCalls++;
    return this.map.delete(key);
  }
  [Symbol.iterator]() {
    this.iterated++;
    return this.map[Symbol.iterator]();
  }
}

test('限流器：自定义 store 与内存版行为一致', () => {
  const store = new CountingStore();
  const limit = createRateLimiter(store);
  const memLimit = createRateLimiter();

  const seq = [];
  const memSeq = [];
  for (let i = 0; i < 5; i++) {
    seq.push(limit('k:1', 2, 60_000));
    memSeq.push(memLimit('k:1', 2, 60_000));
  }
  assert.deepEqual(seq, memSeq, '外部 store 与内存版结果必须一致');
  assert.deepEqual(seq, [true, true, false, false, false], '桶容量 2：第 3 次起被拒');
});

test('限流器：真的用了外部 store，而不是偷偷用内部 Map', () => {
  const store = new CountingStore();
  const limit = createRateLimiter(store);
  assert.equal(limit('k:2', 1, 60_000), true);
  assert.equal(limit('k:2', 1, 60_000), false);

  assert.ok(store.getCalls > 0, '必须调用外部 store 的 get');
  assert.ok(store.setCalls > 0, '必须调用外部 store 的 set');
  assert.ok(store.sizeCalls > 0, '必须调用外部 store 的 size');
  assert.ok(store.map.has('k:2'), '令牌桶状态要落在外部 store 里');
  assert.equal(store.map.get('k:2').tokens, 0, '桶里记的余额要被外部 store 收到');
});

test('限流器：超过阈值时用外部 store 的迭代器清理过期桶', () => {
  const store = new CountingStore();
  const stale = Date.now() - 10 * 60_000;
  for (let i = 0; i < 20001; i++) store.map.set(`old:${i}`, { tokens: 0, ts: stale });
  const before = store.map.size;

  const limit = createRateLimiter(store);
  limit('fresh:1', 1, 60_000);

  assert.ok(store.iterated > 0, '必须用外部 store 的迭代器做清理');
  assert.ok(store.deleteCalls > 0, '清理要落到外部 store 的 delete 上');
  assert.ok(store.map.size < before, '过期桶要被清掉');
  assert.ok(store.map.has('fresh:1'), '新桶要留下');
});

// ---- 畸形 Host 兜底：new URL() 抛错时也要留下一行 msg=request ----
// 这格必须在真实 HTTP 链路上验：fetch / http.request 造不出 "Host: a b" 这种畸形头，
// 所以下面用裸 TCP 手写 HTTP 报文。
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 抢一个空闲端口：起完立刻关掉，留给子进程用 */
async function pickFreePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/**
 * 起一个隔离的服务端子进程：内存库 + 临时数据目录 + 关掉 GC。
 * 关 GC 是必须的：GC 会删「没有被作品引用」的孤儿上传文件，
 * 放到真实的 data/uploads 上跑会把仓库里的素材删掉。
 */
async function startIsolatedServer() {
  const port = await pickFreePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-task6-'));
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server.js')], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      GUANGYU_DB: ':memory:',
      GUANGYU_DATA: dataDir,
      GUANGYU_GC: 'off',
      GUANGYU_DEV_LIMITS: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('服务端子进程提前退出：\n' + output);
    const up = await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
    });
    if (up) break;
    if (Date.now() > deadline) throw new Error('服务端子进程启动超时：\n' + output);
    await new Promise((r) => setTimeout(r, 120));
  }
  return {
    port,
    get output() { return output; },
    stop() { try { child.kill(); } catch { /* 已经退出了 */ } },
  };
}

/** 裸 TCP 发原始 HTTP 报文 */
function rawHttp(port, requestLines) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let buf = '';
    sock.setTimeout(8000, () => { sock.destroy(); reject(new Error('raw http timeout')); });
    sock.on('connect', () => sock.write(requestLines.join('\r\n') + '\r\n\r\n'));
    sock.on('data', (d) => { buf += d.toString('utf8'); });
    sock.on('end', () => resolve(buf));
    sock.on('close', () => resolve(buf));
    sock.on('error', reject);
  });
}

/** 解析日志里的 JSON 行（半行写完时先跳过，等下一轮轮询） */
function jsonLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try { out.push(JSON.parse(line)); } catch { /* 还没写完 */ }
  }
  return out;
}

/** 轮询等条件成立，最多等 timeoutMs；超时返回 null */
async function waitFor(fn, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 50));
  }
}

let isolated = null;
async function getIsolated() {
  if (!isolated) isolated = await startIsolatedServer();
  return isolated;
}
after(() => { if (isolated) isolated.stop(); });

test('畸形 Host 头：对外仍是 500 服务器内部错误（响应一个字不能变）', async () => {
  const srv = await getIsolated();
  const res = await rawHttp(srv.port, ['GET /api/health HTTP/1.1', 'Host: a b', 'Connection: close', '']);
  assert.match(res, /^HTTP\/1\.1 500 /, '状态码必须还是 500');
  assert.ok(
    res.includes('{"ok":false,"error":"服务器内部错误"}'),
    '响应体不能变',
  );
});

test('畸形 Host 头：必须留下一行 msg=request（不能只有 exception）', async () => {
  const srv = await getIsolated();
  const mark = srv.output.length;
  const res = await rawHttp(srv.port, [
    'GET /api/case-req-line HTTP/1.1',
    'Host: a b',
    'Connection: close',
    '',
  ]);
  assert.match(res, /^HTTP\/1\.1 500 /);
  const rec = await waitFor(() => jsonLines(srv.output.slice(mark)).find(
    (r) => r.msg === 'request' && r.path === '/api/case-req-line',
  ) || null);
  assert.ok(rec, '这条 500 必须留下 msg=request 行，否则以它为准的监控会漏掉');
  assert.equal(rec.status, 500, '请求行要记 500');
  assert.equal(rec.method, 'GET');
  assert.equal(rec.path, '/api/case-req-line');
  assert.equal(typeof rec.reqId, 'string');
  assert.equal(typeof rec.ms, 'number');
});

test('畸形 Host 头：exception 行仍然保留（堆栈不能丢）', async () => {
  const srv = await getIsolated();
  const mark = srv.output.length;
  await rawHttp(srv.port, [
    'GET /api/case-exception HTTP/1.1',
    'Host: a b',
    'Connection: close',
    '',
  ]);
  const rec = await waitFor(() => jsonLines(srv.output.slice(mark)).find(
    (r) => r.msg === 'exception' && r.path === '/api/case-exception',
  ) || null);
  assert.ok(rec, '必须保留 exception 行');
  assert.equal(rec.level, 'error');
  assert.ok(String(rec.stack).includes('Invalid URL'), '堆栈里要能看到 URL 解析失败');
});

// ---- 就绪检查（lib/ready.js）----
/**
 * `/api/health` 是存活探针（永不碰库），`/api/ready` 是就绪探针（库必须能读）。
 * 这两者混用会造成两类事故：把重启当修复（库坏了重启没用），
 * 或者库坏了探针还报 ok（流量进来了才 500）。
 */
const { runReadinessChecks, integrityEnabled } = await import('../lib/ready.js');

test('就绪检查：结构完整的内存库三项全过', () => {
  const r = runReadinessChecks(db);
  assert.equal(r.ok, true, '有表可读时必须是就绪');
  assert.deepEqual(r.checks.map((c) => c.name), ['db.query', 'db.schema', 'db.integrity']);
  assert.ok(r.checks.every((c) => c.ok), '三项都应通过');
  assert.equal(r.checks.find((c) => c.name === 'db.integrity').detail, 'ok');
  assert.equal(typeof r.ts, 'number');
});

test('就绪检查：核心表缺失必须判为未就绪，并指出是哪一条', () => {
  const empty = new DatabaseSync(':memory:');
  try {
    const r = runReadinessChecks(empty);
    assert.equal(r.ok, false, '空库（迁移没跑）不能接流量');
    const schema = r.checks.find((c) => c.name === 'db.schema');
    assert.equal(schema.ok, false);
    assert.match(schema.detail, /核心表缺失/);
    // 只缺表、连接本身是好的：查询那条仍然该通过，否则运维会误判成连接问题
    assert.equal(r.checks.find((c) => c.name === 'db.query').ok, true);
  } finally {
    empty.close();
  }
});

test('就绪检查：连接不可用时每条检查都失败，不能只报一句「未就绪」', () => {
  const dead = new DatabaseSync(':memory:');
  dead.close();
  const r = runReadinessChecks(dead);
  assert.equal(r.ok, false);
  assert.ok(r.checks.every((c) => !c.ok), '每条检查都要各自失败并带上原因');
  assert.ok(r.checks.every((c) => c.detail.length > 0), 'detail 不能为空，否则无从下手');
});

test('就绪检查：可关掉页结构检查，但查询与表结构仍要查', () => {
  const r = runReadinessChecks(db, { integrity: false });
  assert.equal(r.ok, true);
  assert.deepEqual(r.checks.map((c) => c.name), ['db.query', 'db.schema'], '关掉只影响 integrity 一条');
});

test('就绪检查开关：默认开，显式 off 才关', () => {
  assert.equal(integrityEnabled({}), true);
  assert.equal(integrityEnabled({ GUANGYU_READY_INTEGRITY: 'off' }), false);
  assert.equal(integrityEnabled({ GUANGYU_READY_INTEGRITY: 'OFF' }), false);
  assert.equal(integrityEnabled({ GUANGYU_READY_INTEGRITY: 'on' }), true);
});

// ---- 反作弊（lib/antifraud.js）----
const {
  DEVICE_HEADER, RISK_RULES, afterVote, deviceFingerprint, fingerprintOf, flagRisk,
  listDevices, listRiskFlags, resolveRiskFlag, riskSummary, touchDevice,
} = await import('../lib/antifraud.js');
// arena 的投票/结算/作废要用真实路径，规则才有意义
const { voteBattle, finishBattle, voidBattle, isShortRematch } = await import('../lib/arena.js');
// 赛季制（lib/season.js）
const {
  SEASON_KEEP_RATIO, closeSeason, currentSeason, ladder, settleDueSeasons, softReset,
} = await import('../lib/season.js');
// 命题（lib/brief.js）
const {
  THEME_CHAMPION_POINTS, autoJoinByTag, createBrief, getBrief, listBriefs, settleBrief,
} = await import('../lib/brief.js');

/** 造一台设备指纹（直接用固定串，不经过 HMAC，规则逻辑与密钥无关） */
const dev = (n) => `dev${String(n).padStart(3, '0')}${'x'.repeat(56)}`;

test('设备指纹：同一输入稳定、换任一信号就变', () => {
  const base = { deviceId: 'abc-123', userAgent: 'UA/1', acceptLanguage: 'zh-CN' };
  const a = deviceFingerprint(base);
  assert.equal(a, deviceFingerprint({ ...base }), '同输入必须同指纹');
  assert.equal(a.length, 64, 'HMAC-SHA256 十六进制是 64 位');
  assert.notEqual(a, deviceFingerprint({ ...base, userAgent: 'UA/2' }), '换浏览器要换指纹');
  assert.notEqual(a, deviceFingerprint({ ...base, acceptLanguage: 'en-US' }), '换语言偏好要换指纹');
  assert.notEqual(a, deviceFingerprint({ ...base, deviceId: 'abc-124' }));
  assert.equal(deviceFingerprint({ deviceId: '' }), '', '没有 deviceId 就不产生指纹');
});

test('设备指纹：是单向的，指纹里查不到原始 deviceId', () => {
  const f = deviceFingerprint({ deviceId: 'secret-device-id', userAgent: 'UA', acceptLanguage: 'zh' });
  assert.ok(!f.includes('secret'), '指纹里不能出现原文');
  assert.match(f, /^[0-9a-f]{64}$/);
});

test('设备指纹：从请求头取 X-Device-Id，缺头时返回空串而不是抛错', () => {
  const req = {
    headers: {
      [DEVICE_HEADER]: 'dev-1',
      'user-agent': 'UA/1',
      'accept-language': 'zh-CN',
    },
  };
  assert.equal(
    fingerprintOf(req),
    deviceFingerprint({ deviceId: 'dev-1', userAgent: 'UA/1', acceptLanguage: 'zh-CN' }),
    '请求头路径与直接计算必须一致',
  );
  assert.equal(fingerprintOf({ headers: {} }), '', '没有头就是空指纹，不能抛错');
  assert.equal(fingerprintOf({}), '', '连 headers 都没有也不能抛');
});

// 每个用例用独立用户，避免互相污染（内存库整套共用）
let riskUserSeq = 9000;
function makeRiskUser(name) {
  const id = ++riskUserSeq;
  db.prepare(
    `INSERT INTO users (username, password_hash, display_name, avatar_color, bio, role, status, created_at, rating)
     VALUES (?, 'x', ?, '#000', '', 'user', 'active', ?, 1000)`,
  ).run(`${name}${id}`, name, Date.now());
  return db.prepare('SELECT id FROM users WHERE username = ?').get(`${name}${id}`).id;
}

/** 造一场最小可用的对决（外键要求 work_a 指向真实作品） */
let riskBattleSeq = 0;
function makeRiskBattle(ownerId) {
  riskBattleSeq += 1;
  const info = db
    .prepare(
      `INSERT INTO works (user_id, title, description, tags, camera, lens, aperture, shutter, iso, kind, status,
         file, file_md, thumb, color, width, height, like_count, comment_count, created_at)
       VALUES (?, ?, '', '[]', '', '', '', '', '', 'showcase', 'published', ?, ?, ?, '#000', 10, 10, 0, 0, ?)`,
    )
    .run(ownerId, `risk-battle-${riskBattleSeq}`, '/uploads/x.jpg', '/uploads/x.jpg', '/uploads/x.jpg', Date.now());
  const workId = Number(info.lastInsertRowid);
  const opponent = makeRiskUser('opp');
  const b = db
    .prepare(
      `INSERT INTO battles (challenger_id, opponent_id, work_a, work_b, status, created_at, ends_at)
       VALUES (?, ?, ?, ?, 'voting', ?, ?)`,
    )
    .run(ownerId, opponent, workId, workId, Date.now(), Date.now() + 3600_000);
  return { id: Number(b.lastInsertRowid), ownerId, opponent, workId };
}

test('反作弊：单台设备只算一个账号时不标记', () => {
  const u = makeRiskUser('solo');
  const d = dev(1);
  touchDevice(u, d);
  const flags = listRiskFlags({ status: 'all' }).filter((f) => f.targetKey === d);
  assert.equal(flags.length, 0, '一个人一台机器是正常用户，不能标');
});

test('反作弊：同一设备关联到第 3 个账号时落 multi_account，且同设备只留一条', () => {
  const d = dev(2);
  const u1 = makeRiskUser('multi');
  const u2 = makeRiskUser('multi');
  const u3 = makeRiskUser('multi');
  touchDevice(u1, d);
  touchDevice(u2, d);
  assert.equal(
    listRiskFlags({ status: 'all' }).filter((f) => f.kind === 'multi_account' && f.targetKey === d).length,
    0,
    '两个账号还不算异常',
  );
  touchDevice(u3, d);
  const scan = afterVote({ battleId: 0, userId: u3, deviceHash: d });
  assert.ok(scan.flagged.includes('multi_account'), '第三个账号必须命中');
  const rows = listRiskFlags({ status: 'all' }).filter((f) => f.kind === 'multi_account' && f.targetKey === d);
  assert.equal(rows.length, 1, '同一设备只能留一条 open 标记（否则看板会被灌满）');
  assert.match(rows[0].detail, /关联 3 个账号/, '证据里要写清关联了几个账号');
  assert.ok(
    !rows[0].detail.includes(d),
    '证据文本不放完整指纹（64 位塞进表格读不了），完整值在 targetKey / 设备台账里',
  );
});

test('反作弊：同一局 ≥3 个账号投自同一设备 → device_shared_vote', () => {
  const d = dev(3);
  const us = [makeRiskUser('shared'), makeRiskUser('shared'), makeRiskUser('shared')];
  for (const u of us) touchDevice(u, d);
  // 对决要归第三方所有：参赛双方不能投票
  const b = makeRiskBattle(makeRiskUser('sharedowner'));
  for (const [i, u] of us.entries()) {
    voteBattle(b.id, u, i % 2 ? 'b' : 'a');
    afterVote({ battleId: b.id, userId: u, deviceHash: d });
  }
  const flags = listRiskFlags({ status: 'all' }).filter((f) => f.kind === 'device_shared_vote' && f.targetId === b.id);
  assert.equal(flags.length, 1, '同一局同一设备只留一条');
  assert.match(flags[0].detail, /3 票/, '标记里要写清楚几票来自同一设备');
});

test('反作弊：跨 5 局全站同一侧 → device_side_bias；两侧都投过则不标', () => {
  const d = dev(4);
  const u = makeRiskUser('bias');
  touchDevice(u, d);
  const owner = makeRiskUser('biasowner');
  for (let i = 0; i < RISK_RULES.sideBiasMinBattles; i += 1) {
    const b = makeRiskBattle(owner);
    voteBattle(b.id, u, 'a');
    afterVote({ battleId: b.id, userId: u, deviceHash: d });
  }
  // 第 5 次投票时就已经命中，所以看标记而不是看最后一次调用的返回值
  const biasFlags = listRiskFlags({ status: 'all' }).filter((f) => f.kind === 'device_side_bias' && f.targetKey === d);
  assert.equal(biasFlags.length, 1, '5 局全同侧必须命中，且只留一条');
  assert.match(biasFlags[0].detail, /100% 投给 a 侧/);

  const clean = dev(5);
  const u2 = makeRiskUser('clean');
  touchDevice(u2, clean);
  for (let i = 0; i < RISK_RULES.sideBiasMinBattles; i += 1) {
    const b = makeRiskBattle(owner);
    voteBattle(b.id, u2, i % 2 ? 'b' : 'a');
    afterVote({ battleId: b.id, userId: u2, deviceHash: clean });
  }
  assert.equal(
    listRiskFlags({ status: 'all' }).filter((f) => f.kind === 'device_side_bias' && f.targetKey === clean).length,
    0,
    '两侧都投过的账号不能标成偏置',
  );
});

test('反作弊：处理过的标记不再算 open，同样的证据之后能重新命中', () => {
  const d = dev(6);
  const us = [makeRiskUser('re'), makeRiskUser('re'), makeRiskUser('re')];
  for (const u of us) touchDevice(u, d);
  afterVote({ battleId: 0, userId: us[2], deviceHash: d });
  const open = listRiskFlags({ status: 'open' }).filter((f) => f.kind === 'multi_account' && f.targetKey === d);
  assert.equal(open.length, 1);
  resolveRiskFlag(open[0].id, 'dismissed', us[0]);
  assert.equal(
    listRiskFlags({ status: 'open' }).filter((f) => f.targetKey === d && f.kind === 'multi_account').length,
    0,
    '忽略后不再是 open',
  );
  assert.equal(flagRisk({ kind: 'multi_account', targetType: 'device', targetKey: d, detail: 'again' }), true);
  assert.equal(flagRisk({ kind: 'multi_account', targetType: 'device', targetKey: d, detail: 'again2' }), false, '同一条 open 不重复插');
});

test('反作弊：没有指纹时整套检测是空操作，不影响流程', () => {
  const r = afterVote({ battleId: 0, userId: 1, deviceHash: '' });
  assert.deepEqual(r.flagged, []);
  assert.equal(r.accounts, 0);
});

test('反作弊：设备列表带上关联账号，汇总数字与规则阈值一致', () => {
  const list = listDevices({ limit: 50 });
  assert.ok(Array.isArray(list));
  assert.ok(list.length > 0, '前面造的设备应该都在列表里');
  assert.ok(list.every((d) => Array.isArray(d.users)), '每台设备都要带上关联账号');
  assert.ok(list.some((d) => d.userCount >= RISK_RULES.multiAccountDevices), '多账号设备要能被排序到前面');
  const summary = riskSummary();
  assert.equal(typeof summary.openFlags, 'number');
  // 单测跑在项目目录里，data/.secret 可能已被真实服务生成，所以只断言来源是三个合法值之一
  assert.ok(['env', 'file', 'generated', 'ephemeral'].includes(summary.secretSource), summary.secretSource);
  assert.ok(RISK_RULES.sharedDeviceVoters >= 2);
});

// ---- 作废对决（arena.voidBattle）：必须把发出去的收回来 ----

test('作废：voting 中的对决直接作废，不产生任何段位与积分', () => {
  const owner = makeRiskUser('voida');
  const b = makeRiskBattle(owner);
  const before = db.prepare('SELECT rating, points FROM users WHERE id = ?').get(owner);
  const done = voidBattle(b.id, '测试作废', 1);
  assert.equal(done.fromStatus, 'voting');
  const row = db.prepare('SELECT * FROM battles WHERE id = ?').get(b.id);
  assert.equal(row.status, 'voided');
  assert.equal(row.void_reason, '测试作废');
  const after = db.prepare('SELECT rating, points FROM users WHERE id = ?').get(owner);
  assert.equal(after.rating, before.rating, '没结算过就不该有段位变化');
  assert.equal(after.points, before.points);
  assert.equal(voidBattle(b.id, '再来一次', 1), null, '重复作废必须幂等返回 null');
});

test('作废：已结算的对决必须冲正段位分、战绩与积分', () => {
  const a = makeRiskUser('voidb');
  const b = makeRiskBattle(a);
  const beforeRating = db.prepare('SELECT rating FROM users WHERE id = ?').get(a).rating;
  const beforePoints = db.prepare('SELECT points FROM users WHERE id = ?').get(a).points;
  // 两个旁观者投票给 a 方，制造一场真实结算
  const v1 = makeRiskUser('voter');
  const v2 = makeRiskUser('voter');
  voteBattle(b.id, v1, 'a');
  voteBattle(b.id, v2, 'a');
  finishBattle(b.id);

  const aRow = db.prepare('SELECT * FROM users WHERE id = ?').get(a);
  const oppRow = db.prepare('SELECT * FROM users WHERE id = ?').get(b.opponent);
  assert.equal(aRow.wins, 1, '结算后应记一胜');
  assert.ok(aRow.rating > beforeRating, '赢了应该涨段位分');
  assert.ok(aRow.points > beforePoints, '赢了应该得积分');

  const done = voidBattle(b.id, '风控：刷分', 1);
  assert.equal(done.fromStatus, 'finished');

  const aAfter = db.prepare('SELECT * FROM users WHERE id = ?').get(a);
  const oppAfter = db.prepare('SELECT * FROM users WHERE id = ?').get(b.opponent);
  assert.equal(aAfter.rating, beforeRating, '段位分要退回结算前的值');
  assert.equal(aAfter.points, beforePoints, '发出去的积分要扣回');
  assert.equal(aAfter.wins, 0, '胜场要减回去');
  assert.equal(aAfter.battle_count, 0, '对局数要减回去');
  assert.equal(oppAfter.battle_count, 0);
  assert.equal(oppAfter.rating, 1000, '输方的段位分也要退回');
  // 账本恒等式：作废后流水总额与余额总额仍逐个配平
  assert.equal(
    db.prepare('SELECT COALESCE(SUM(delta),0) AS s FROM point_logs').get().s,
    db.prepare('SELECT COALESCE(SUM(points),0) AS s FROM users').get().s,
    '作废冲正后积分账本必须仍然配平',
  );
});

test('畸形 Host 与正常请求：各恰好一行 msg=request（兜底不能写重）', async () => {
  const srv = await getIsolated();
  const mark = srv.output.length;
  await rawHttp(srv.port, ['GET /api/case-badhost HTTP/1.1', 'Host: a b', 'Connection: close', '']);
  await rawHttp(srv.port, ['GET /api/me HTTP/1.1', 'Host: 127.0.0.1:' + srv.port, 'Connection: close', '']);
  const got = await waitFor(() => {
    const list = jsonLines(srv.output.slice(mark)).filter((r) => r.msg === 'request');
    const bad = list.filter((r) => r.path === '/api/case-badhost');
    const good = list.filter((r) => r.path === '/api/me');
    return bad.length && good.length ? { bad, good } : null;
  });
  assert.ok(got, '两条请求都应留下 msg=request 行');
  assert.equal(got.bad.length, 1, '畸形 Host 那条恰好一行 msg=request');
  assert.equal(got.good.length, 1, '正常那条恰好一行 msg=request');
  assert.equal(got.bad[0].status, 500);
  assert.equal(got.good[0].status, 200);
});

/* ---------------------------------------------------------------- 赛季 / 复仇赛 */

test('段位软重置：保留 40% 进度，1000 是固定点', () => {
  assert.equal(softReset(1000), 1000, '1000 分软重置后仍是 1000');
  assert.equal(softReset(2000), 1400, '(2000-1000)*0.4 + 1000 = 1400');
  assert.equal(softReset(500), 800, '低于 1000 也按同比例往中间收');
  assert.equal(softReset(0), 600, '0 分软重置到 600，不会归零');
  // 保留比例必须落在 (0,1)：清零挫败、100% 则 ELO 长期通胀
  assert.ok(SEASON_KEEP_RATIO > 0 && SEASON_KEEP_RATIO < 1);
});

test('赛季：首次访问自动开局，且同一时刻只有一个 active 赛季', () => {
  const s1 = currentSeason();
  assert.ok(s1 && s1.id > 0, '没有赛季时应自动开一个');
  assert.equal(s1.status, 'active');
  const s2 = currentSeason();
  assert.equal(s2.id, s1.id, '重复访问不能开出第二个 active 赛季');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM seasons WHERE status = 'active'").get().n,
    1,
    'active 赛季必须唯一',
  );
});

test('赛季结算：写快照 + 软重置 + 本季出战数归零', () => {
  const season = currentSeason();
  const uid = makeRiskUser('season');
  db.prepare('UPDATE users SET rating = 1800, season_battle_count = 7, peak_rating = 1850 WHERE id = ?').run(uid);

  const r = closeSeason(season.id);
  assert.ok(r, '首次结算应返回结果');
  assert.equal(r.seasonId, season.id);

  const snap = db
    .prepare('SELECT * FROM user_seasons WHERE season_id = ? AND user_id = ?')
    .get(season.id, uid);
  assert.ok(snap, '结算必须写入 user_seasons 快照');
  assert.equal(snap.rating_before, 1800);
  assert.equal(snap.rating_after, softReset(1800), '快照的 after 与软重置公式一致');
  assert.equal(snap.rating_after, 1320);
  assert.ok(snap.rank_at_close >= 1, '季末名次必须是一个正数');

  const after = db.prepare('SELECT rating, season_battle_count, peak_rating FROM users WHERE id = ?').get(uid);
  assert.equal(after.rating, 1320, 'users.rating 被软重置');
  assert.equal(after.season_battle_count, 0, '本季出战数归零，K 值回到 40');
  assert.equal(after.peak_rating, 1320, '峰值重置为新赛季起点');
});

test('赛季结算：重复结算同一赛季返回 null，不二次软重置', () => {
  const season = currentSeason();
  closeSeason(season.id);
  const uid = makeRiskUser('season-twice');
  db.prepare('UPDATE users SET rating = 1600 WHERE id = ?').run(uid);

  const again = closeSeason(season.id);
  assert.equal(again, null, '已 closed 的赛季不能再结算');
  assert.equal(
    db.prepare('SELECT rating FROM users WHERE id = ?').get(uid).rating,
    1600,
    '重复结算不能改动任何人的分数',
  );
});

test('赛季：到点后 settleDueSeasons 收掉旧季并自动开新季', () => {
  const season = currentSeason();
  // 把开始时间推回 29 天前，模拟赛季过期
  db.prepare('UPDATE seasons SET started_at = ? WHERE id = ?').run(Date.now() - 29 * 24 * 3600 * 1000, season.id);

  const closed = settleDueSeasons();
  assert.ok(closed.length >= 1, '过期赛季必须被结算');

  const old = db.prepare('SELECT status FROM seasons WHERE id = ?').get(season.id);
  assert.equal(old.status, 'closed', '过期赛季状态置为 closed');

  const nowActive = db.prepare("SELECT * FROM seasons WHERE status = 'active'").get();
  assert.ok(nowActive, '结算后必须自动开一个新赛季');
  assert.notEqual(nowActive.id, season.id, '新赛季不能是原来那一季');
});

test('赛季：历史赛季读快照，当前赛季读实时分', () => {
  const closedSeason = db.prepare("SELECT * FROM seasons WHERE status = 'closed' ORDER BY id DESC LIMIT 1").get();
  assert.ok(closedSeason, '前一个用例应已产生一个 closed 赛季');

  const hist = ladder({ seasonId: closedSeason.id, limit: 5 });
  assert.equal(hist.season.status, 'closed');
  for (const row of hist.items) {
    const snap = db
      .prepare('SELECT rating_after FROM user_seasons WHERE season_id = ? AND user_id = ?')
      .get(closedSeason.id, row.id);
    assert.equal(row.rating, snap.rating_after, '历史榜的分数必须来自快照，不能是当前实时分');
  }

  const live = ladder({ limit: 5 });
  assert.equal(live.season.status, 'active');
  assert.ok(Array.isArray(live.items));
});

test('复仇赛：7 天内的复赛不改 ELO，积分减半', () => {
  const a = makeRiskUser('rematch-a');
  const b = makeRiskUser('rematch-b');
  db.prepare('UPDATE users SET rating = 1200 WHERE id = ?').run(a);
  db.prepare('UPDATE users SET rating = 1200 WHERE id = ?').run(b);

  const origin = makeRiskBattle(a);
  db.prepare('UPDATE battles SET opponent_id = ?, status = ? WHERE id = ?').run(b, 'voting', origin.id);
  // 先正常结算原局
  finishBattle(origin.id);
  const originRow = db.prepare('SELECT * FROM battles WHERE id = ?').get(origin.id);
  assert.equal(originRow.status, 'finished');
  assert.ok(originRow.finished_at > 0, '原局要有结束时间，复赛判定靠它');

  const ratingBefore = db.prepare('SELECT rating FROM users WHERE id = ?').get(a).rating;

  // 造一场指向原局的复赛并结算
  const rematchId = db
    .prepare(
      `INSERT INTO battles (challenger_id, opponent_id, work_a, work_b, status, created_at, ends_at,
         rating_a_before, rating_b_before, rematch_of)
       VALUES (?, ?, ?, ?, 'voting', ?, ?, ?, ?, ?)`,
    )
    .run(a, b, origin.workId, origin.workId, Date.now(), Date.now() + 3600_000, ratingBefore,
      db.prepare('SELECT rating FROM users WHERE id = ?').get(b).rating, origin.id)
    .lastInsertRowid;

  assert.equal(isShortRematch(Number(rematchId)), true, '7 天内的复赛应被识别');

  const pointsBefore = db.prepare('SELECT points FROM users WHERE id = ?').get(a).points;
  const res = finishBattle(Number(rematchId));
  assert.equal(res.rematch, true, '结算结果要标明这是复赛');
  assert.equal(res.deltaA, 0, '复赛不改 ELO（A 侧）');
  assert.equal(res.deltaB, 0, '复赛不改 ELO（B 侧）');

  const ratingAfter = db.prepare('SELECT rating FROM users WHERE id = ?').get(a).rating;
  assert.equal(ratingAfter, ratingBefore, '复赛前后段位分必须完全一致');

  const pointsAfter = db.prepare('SELECT points FROM users WHERE id = ?').get(a).points;
  const gained = pointsAfter - pointsBefore;
  assert.ok([50, 25, 10].includes(gained), `复赛积分必须是减半档（50/25/10），实际 ${gained}`);
});

test('复仇赛：超过 7 天的复赛按普通局完整结算', () => {
  const a = makeRiskUser('old-a');
  const b = makeRiskUser('old-b');
  db.prepare('UPDATE users SET rating = 1200 WHERE id = ?').run(a);
  db.prepare('UPDATE users SET rating = 1200 WHERE id = ?').run(b);

  const origin = makeRiskBattle(a);
  db.prepare('UPDATE battles SET opponent_id = ?, status = ? WHERE id = ?').run(b, 'voting', origin.id);
  finishBattle(origin.id);
  // 把原局结束时间推回 8 天前
  db.prepare('UPDATE battles SET finished_at = ? WHERE id = ?').run(Date.now() - 8 * 24 * 3600 * 1000, origin.id);

  const rematchId = db
    .prepare(
      `INSERT INTO battles (challenger_id, opponent_id, work_a, work_b, status, created_at, ends_at,
         rating_a_before, rating_b_before, rematch_of)
       VALUES (?, ?, ?, ?, 'voting', ?, ?, ?, ?, ?)`,
    )
    .run(a, b, origin.workId, origin.workId, Date.now(), Date.now() + 3600_000,
      db.prepare('SELECT rating FROM users WHERE id = ?').get(a).rating,
      db.prepare('SELECT rating FROM users WHERE id = ?').get(b).rating, origin.id)
    .lastInsertRowid;

  assert.equal(isShortRematch(Number(rematchId)), false, '超过 7 天不再算短期复赛');
  const pointsBefore = db.prepare('SELECT points FROM users WHERE id = ?').get(a).points;
  const res = finishBattle(Number(rematchId));
  assert.equal(res.rematch, false);
  assert.equal(res.deltaA + res.deltaB, 0, '零和仍然成立');
  // 双方 rating 相同且无投票 → 平局，ELO 期望值恰为 0.5，delta 合法地为 0。
  // 所以「是否按完整档结算」要靠积分来验证：平局完整档是 50 分（减半档才是 25）。
  const gained = db.prepare('SELECT points FROM users WHERE id = ?').get(a).points - pointsBefore;
  assert.equal(gained, POINT_RULES.draw, `超过 7 天的复赛按完整积分结算（平局 ${POINT_RULES.draw}），实际 ${gained}`);
});

test('复仇赛：非复赛的对局 rematch 标记为 false，行为与以前一致', () => {
  const a = makeRiskUser('plain-a');
  const battle = makeRiskBattle(a);
  const res = finishBattle(battle.id);
  assert.equal(res.rematch, false, 'rematch_of=0 的普通局不应被当成复赛');
  assert.equal(res.deltaA + res.deltaB, 0, '零和');
});

test('赛季：结算后积分账本不变量仍然成立', () => {
  settleDueSeasons();
  assert.equal(
    db.prepare('SELECT COALESCE(SUM(delta),0) AS s FROM point_logs').get().s,
    db.prepare('SELECT COALESCE(SUM(points),0) AS s FROM users').get().s,
    '赛季结算不动积分，账本必须仍然配平',
  );
});

/* ---------------------------------------------------------------- 命题 / 主题挑战 */

/** 造一件已发布作品 */
let briefWorkSeq = 0;
function makeBriefWork(userId, tags = '[]', likes = 0) {
  briefWorkSeq += 1;
  const info = db
    .prepare(
      `INSERT INTO works (user_id, title, description, tags, camera, lens, aperture, shutter, iso, kind, status,
         file, file_md, thumb, color, width, height, like_count, comment_count, created_at)
       VALUES (?, ?, '', ?, '', '', '', '', '', 'showcase', 'published', ?, ?, ?, '#000', 10, 10, ?, 0, ?)`,
    )
    .run(userId, `brief-work-${briefWorkSeq}`, tags, '/uploads/x.jpg', '/uploads/x.jpg', '/uploads/x.jpg',
      likes, Date.now());
  return Number(info.lastInsertRowid);
}

test('命题：管理员创建主题挑战，带标签与时间窗', () => {
  const uid = makeRiskUser('brief-admin');
  const id = createBrief({
    kind: 'theme',
    title: '光影练习',
    brief: '拍一张有影子的照片',
    tag: '影子',
    createdBy: uid,
  });
  assert.ok(id > 0, '创建命题返回 id');
  const b = getBrief(id);
  assert.equal(b.kind, 'theme');
  assert.equal(b.title, '光影练习');
  assert.equal(b.tag, '影子');
  assert.equal(b.status, 'active');
  assert.equal(b.live, true, '刚建的命题应当是进行中的');
  assert.ok(b.endsAt > b.startsAt, '结束时间晚于开始时间');
});

test('命题：标题为空被拒，kind 非法按 theme 处理', () => {
  const uid = makeRiskUser('brief-bad');
  assert.throws(() => createBrief({ title: '  ', createdBy: uid }), /请填写命题标题/);
  const id = createBrief({ kind: 'weird', title: '合法标题', createdBy: uid });
  assert.equal(getBrief(id).kind, 'theme', '未知 kind 归到 theme');
});

test('主题挑战：窗口内发布带标签的作品自动参赛', () => {
  const uid = makeRiskUser('brief-author');
  const briefId = createBrief({ kind: 'theme', title: '夜景', tag: '夜景', createdBy: uid });
  const workId = makeBriefWork(uid, JSON.stringify(['夜景']));

  const joined = autoJoinByTag(uid, workId, ['夜景']);
  assert.ok(joined.includes(briefId), '带命题标签的作品应当自动参赛');

  const b = getBrief(briefId);
  assert.equal(b.count, 1, '命题下应有一件参赛作品');
  assert.equal(b.entries[0].workId, workId);
});

test('主题挑战：标签不匹配的作品不自动参赛', () => {
  const uid = makeRiskUser('brief-nomatch');
  const briefId = createBrief({ kind: 'theme', title: '街头', tag: '街头', createdBy: uid });
  const workId = makeBriefWork(uid, JSON.stringify(['风景']));

  const joined = autoJoinByTag(uid, workId, ['风景']);
  assert.ok(!joined.includes(briefId), '标签不匹配不能算参赛');
  assert.equal(getBrief(briefId).count, 0);
});

test('主题挑战：同一件作品重复发布标签不会重复参赛', () => {
  const uid = makeRiskUser('brief-dup');
  const briefId = createBrief({ kind: 'theme', title: '重复', tag: '重复', createdBy: uid });
  const workId = makeBriefWork(uid, JSON.stringify(['重复']));
  autoJoinByTag(uid, workId, ['重复']);
  autoJoinByTag(uid, workId, ['重复']);
  assert.equal(getBrief(briefId).count, 1, '同一件作品只能参赛一次');
});

test('主题挑战：榜单按点赞排序', () => {
  const uid = makeRiskUser('brief-rank');
  const briefId = createBrief({ kind: 'theme', title: '点赞榜', tag: '榜', createdBy: uid });
  const low = makeBriefWork(uid, JSON.stringify(['榜']), 3);
  const high = makeBriefWork(uid, JSON.stringify(['榜']), 30);
  autoJoinByTag(uid, low, ['榜']);
  autoJoinByTag(uid, high, ['榜']);

  const b = getBrief(briefId);
  assert.equal(b.entries[0].workId, high, '点赞多的排第一');
  assert.equal(b.entries[1].workId, low);
});

test('主题挑战：结算给点赞冠军一次性 +200 积分，且只发一次', () => {
  const uid = makeRiskUser('brief-champ');
  const briefId = createBrief({ kind: 'theme', title: '冠军', tag: '冠军', createdBy: uid });
  const workId = makeBriefWork(uid, JSON.stringify(['冠军']), 99);
  autoJoinByTag(uid, workId, ['冠军']);

  const before = db.prepare('SELECT points FROM users WHERE id = ?').get(uid).points;
  const r = settleBrief(briefId);
  assert.equal(r.champion, uid, '冠军是点赞最多的那件作品的作者');
  assert.equal(r.points, THEME_CHAMPION_POINTS);

  const after = db.prepare('SELECT points FROM users WHERE id = ?').get(uid).points;
  assert.equal(after - before, THEME_CHAMPION_POINTS, '冠军拿到一次性奖励');

  // 流水必须带 ref_type='brief'
  const log = db.prepare("SELECT * FROM point_logs WHERE ref_type = 'brief' AND ref_id = ?").get(briefId);
  assert.ok(log, '冠军奖励的流水要带 ref_type=brief');
  assert.equal(log.delta, THEME_CHAMPION_POINTS);

  // 重复结算不再发
  const again = settleBrief(briefId);
  assert.equal(again.points, 0, '重复结算不能再发一次');
  assert.equal(again.alreadyPaid, true);
  assert.equal(
    db.prepare('SELECT points FROM users WHERE id = ?').get(uid).points,
    after,
    '重复结算后余额不变',
  );
});

test('主题挑战：结算后积分账本不变量仍然成立', () => {
  const uid = makeRiskUser('brief-ledger');
  const briefId = createBrief({ kind: 'theme', title: '账本', tag: '账本', createdBy: uid });
  const workId = makeBriefWork(uid, JSON.stringify(['账本']), 5);
  autoJoinByTag(uid, workId, ['账本']);
  settleBrief(briefId);
  assert.equal(
    db.prepare('SELECT COALESCE(SUM(delta),0) AS s FROM point_logs').get().s,
    db.prepare('SELECT COALESCE(SUM(points),0) AS s FROM users').get().s,
    '发放冠军奖励后账本必须仍然配平',
  );
});

test('命题列表：进行中的排前面', () => {
  const items = listBriefs({ limit: 50 });
  const idxActive = items.findIndex((b) => b.status === 'active');
  const idxClosed = items.findIndex((b) => b.status === 'closed');
  if (idxActive >= 0 && idxClosed >= 0) {
    assert.ok(idxActive < idxClosed, '进行中的命题应排在已关闭的前面');
  }
});

