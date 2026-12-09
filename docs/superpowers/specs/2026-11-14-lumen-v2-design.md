# 光屿 Lumen v2 设计文档

- **日期**：2026-11-14
- **基线**：`guangyu-source-2026-11-14.zip`（v1，已验证：98/98 断言通过、22 页截图零前端错误）
- **目标**：① 电脑端可用（PWA）② 更多玩法（擂台/练习场/社交/线下四线）③ 更强稳定性（修缺陷 + 加固 + 反作弊 + 审核 + 备份）④ 面向上千人真实公开运营
- **约束**：零依赖、无构建步骤、Node ≥ 22.5、单文件 SQLite（WAL）、原生 ES Module

---

## 0. 背景与已确认的 v1 缺陷

v1 验证发现三处必须先修的问题（详见 `E:\codex\verify\交接验证报告.md`）：

| 编号 | 问题 | 实测证据 |
| --- | --- | --- |
| P0-1 | `POST /api/works/:id/best-advice` 无条件发 30 积分，不校验建议类型、不校验自采纳、"每件只能采纳一条"依赖 `comments.is_best` 标记，而 `comments.remove()` 是硬删除会连带抹掉标记 | 一件练习作品（成本 +10）可产出任意多 × 30 分；路径②（删除后重采纳）通过 UI 完全可达 |
| P1-1 | `battles.work_a ... ON DELETE CASCADE` + 作品硬删除 → 已结算对决整条消失，而 `users.rating`/`points` 不回滚 | 删除作品后对决 404，历史对决数 2 → 1 |
| P2-1 | 畸形百分号编码（`/css/%`）经 `decodeURIComponent` 抛 `URIError`，返回 500 而非 404/403 | — |

附带发现：`comment_count` 的重算 SQL 未过滤 `status='published'`，引入软删除后会放大。

---

## 1. 架构

### 1.1 原则

保持 v1 的三条硬约束不变：**零 npm 依赖、无构建步骤、原生 ES Module**。浏览器端与 Node 端都用原生 ES Module，因此"拆分文件"不需要打包器。

沿用 v1 已有的两个成熟模式，不造新轮子：

- **路由注册**：`add(method, pattern, handler, opts)` → `dispatch()` 统一处理静态资源、CORS/Origin、鉴权、请求体解析、错误映射。
- **视图注入**：`arena.js` 的 `configureArena({refresh, getUser, login})` 模式——视图模块不直接依赖 `app.js` 的状态。

### 1.2 目录结构

```
guangyu/
├─ server.js               # 只保留：迁移执行、路由注册与调度、启动与优雅退出
├─ lib/
│  ├─ db.js                # 连接、PRAGMA、通用数据访问（现有 API 保持不变）
│  ├─ migrations.js        # 【新】版本化迁移数组
│  ├─ auth.js  util.js  moderation.js  arena.js
│  ├─ season.js            # 【新】赛季、段位重置、复仇赛规则
│  ├─ social.js            # 【新】关注、通知
│  ├─ curation.js          # 【新】策展合集
│  ├─ brief.js             # 【新】命题（诊断任务/构图练习/主题挑战）
│  ├─ attendance.js        # 【新】签到核销、候补队列
│  ├─ antifraud.js         # 【新】设备指纹、投票聚集检测
│  ├─ storage.js           # 【新】存储接口 + 本地实现
│  ├─ notify.js            # 【新】通知派发
│  └─ log.js               # 【新】结构化日志
├─ routes/                 # 【新】路由模块
│  ├─ index.js auth.js works.js comments.js arena.js social.js
│  ├─ briefs.js events.js rewards.js admin.js system.js
├─ public/
│  ├─ index.html
│  ├─ manifest.webmanifest  # 【新】
│  ├─ sw.js                 # 【新】必须位于根路径（scope = /）
│  ├─ icons/                # 【新】192/512/maskable PNG
│  ├─ css/app.css
│  └─ js/
│     ├─ app.js arena.js ui.js api.js
│     └─ views/             # 【新】feed work upload profile arena briefs social events admin
├─ scripts/
│  ├─ seed.mjs  test-api.mjs  shoot.mjs  tour.mjs  make-images.py
│  ├─ test-unit.mjs         # 【新】node:test 单元测试
│  ├─ backup.mjs            # 【新】一致性备份
│  └─ make-icons.mjs        # 【新】Edge CDP 渲染 SVG → PNG 图标
├─ data/                    # 运行时数据
└─ docs/
   ├─ 产品方案.md  社区公约.md
   └─ superpowers/specs/     # 【新】设计文档
```

### 1.3 路由模块契约

每个路由模块导出一个 `register(add)`，在 `server.js` 中依次调用：

```js
// routes/auth.js
export function register(add) {
  add('POST', '/api/auth/login', async (ctx) => { ... }, { limit: 8 * 1024 });
}
```

`add` 与 `opts`（`auth: 'user' | 'admin'`、`limit`、`body`、`status`）语义完全沿用 v1，`dispatch()` 无需改动。

### 1.4 视图模块契约

每个视图模块导出一个 `render(container, params, ctx)`，`ctx` 提供 `{ state, api, esc, toast, openModal, confirmDialog, user }`。视图间不互相 import，避免循环依赖。

---

## 2. 数据模型与迁移

### 2.1 迁移机制

新增 `schema_migrations(version INTEGER PRIMARY KEY, name TEXT, applied_at INTEGER)` 与 `lib/migrations.js`：

```js
export const MIGRATIONS = [
  { version: 1, name: 'baseline', up(db) { /* 现有 CREATE TABLE IF NOT EXISTS 全量 */ } },
  { version: 2, name: 'soft-delete', up(db) { /* ... */ } },
  // ...
];
```

`db.js` 在连接后执行 `SELECT MAX(version) FROM schema_migrations`，按序执行未应用的版本，每个版本独立事务。

**v1 迁移是幂等基线**：现有 `CREATE TABLE IF NOT EXISTS` 语句原样搬入，旧库执行后表结构不变，同时写入 `schema_migrations` 记录 v1。

迁移必须幂等且可重复执行（`ADD COLUMN` 前先查 `PRAGMA table_info`）。

### 2.2 迁移清单

| 版本 | 名称 | 内容 |
| --- | --- | --- |
| v1 | baseline | 现有全部建表语句（幂等） |
| v2 | point-ledger | `point_logs` 增 `ref_type`/`ref_id`（P1 Task 2） |
| v3 | best-advice-ledger | `works` 增 `best_advice_id`/`best_advice_awarded`（P1 Task 3） |
| v4 | work-soft-delete | `works` 增 `deleted_at`（P1 Task 4） |
| v5 起 | 由各计划**在开始时认领下一个可用版本号** | P2 反作弊 / 存储 → P3 赛季 → P4 命题 → P5 社交 → P6 线下 |

> **版本号纪律**：迁移版本号一旦发布就**永不修改其 `up()`**，只能往后追加。
> 后续计划写迁移前必须先 `SELECT MAX(version) FROM schema_migrations` 确认下一个可用号；
> `validateMigrations()` 会对重复版本号直接抛错（服务起不来）。

**多尺寸列定义**（避免歧义）：

| 列 | 尺寸 | 用途 |
| --- | --- | --- |
| `file` | 1800px | 大图 / 原图 |
| `file_md` | 1080px | **新增**，作品详情页 |
| `thumb` | 480px | 瀑布流卡片（**复用现有列**） |

旧作品的 `thumb` 仍是 760px，功能正常，只是稍大；新作品写 480px。列表页用 `srcset` 让浏览器按需选图。

### 2.3 软删除设计（修 P1-1）

**核心结论：`battles.work_a` 的 `ON DELETE CASCADE` 不需要重建表。**

外键级联只在**物理 DELETE** 时触发。只要作品改为软删除，行仍然存在，对决记录与配图都保住了。

- `works.takeDown(id)` → 统一的「下架」原语，作者删除与管理员下架**共用**
  （`UPDATE works SET status='removed', deleted_at=? WHERE id=?`，
  `deleted_at` **只在首次写入**（`CASE WHEN deleted_at = 0 THEN ? ELSE deleted_at END`））
  - 原语同时负责：评论批量软删、`comment_count` 重算、采纳标记作废
  - 返回 `{ bestAdviceId, bestAdviceUserId, hasAward, adoptUnresolved }`
- `comments.remove(id)` → `UPDATE comments SET status='deleted' WHERE id=?`
- 列表查询已带 `status='published'` 过滤（`works.list`、`comments.list`），无需额外改动
- `works.byId()` 仍返回被移除作品，由 `server.js` 现有逻辑（`w.status !== 'published'` → 非作者/管理员 403）处理
- **删除时不删文件**——对决卡片仍要显示参赛作品。彻底清理（删文件 + 删行）变成管理员的后台动作
- `comments.create` / `comments.remove` 的 `comment_count` 重算必须加 `status='published'` 过滤

**删除作品时的积分处理（两条路径的唯一差异）**：

| | 评论软删 | `deleted_at` | 采纳标记作废 | 建议者的 30 分 |
| --- | --- | --- | --- | --- |
| 作者删除作品 | ✅ | ✅ | ✅ | **退**（且仅当账上确有配对的发放流水） |
| 管理员下架作品 | ✅ | ✅ | ✅ | **不退**（建议者没有过错，不该为作品被下架买单） |

**冲正的前置校验**：只有账上存在 `ref_type='best_advice' AND ref_id=<commentId> AND delta>0`
的发放流水时才会冲正。找不到对应发放（v1 老库遗留、或数据异常）→ **不扣分**，
但仍清空采纳标记；若采纳标记指向的评论行已缺失，则**保留**标记并写一条
`moderation_logs(action='adopt-anomaly')` 留痕——**绝不静默吞掉那笔积分**。

> **正确的账本不变量**（不是「净额恒为 0」）：
> **① 无孤儿扣分**（不存在没有对应发放的冲正行）；**② 作者删除的作品，其发放与冲正成对**。
> 管理员下架的作品按产品政策**有意**留下未配对的发放——这是策略，不是账本破损。
> 把「`SUM(delta) WHERE ref_type='best_advice'` = 0」当作不变量是错的：
> 它只在"接口用例没触发管理员下架已采纳作品"时成立。


### 2.4 关键表结构

```sql
-- v4 赛季
CREATE TABLE seasons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',   -- active | closed
  created_at INTEGER NOT NULL
);
CREATE TABLE user_seasons (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  season_id INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  rating_before INTEGER NOT NULL,
  rating_after INTEGER NOT NULL,
  peak_rating INTEGER NOT NULL DEFAULT 0,
  rank_at_close INTEGER,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, season_id)
);

-- v5 社交
CREATE TABLE follows (
  follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  following_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, following_id)
);
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,          -- comment reply like bookmark advice battle challenge follow event
  actor_id INTEGER,
  target_type TEXT NOT NULL DEFAULT '',
  target_id INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL DEFAULT '{}',
  read_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE curations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cover TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public',  -- public | private
  created_at INTEGER NOT NULL
);
CREATE TABLE curation_works (
  curation_id INTEGER NOT NULL REFERENCES curations(id) ON DELETE CASCADE,
  work_id INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (curation_id, work_id)
);

-- v6 命题
CREATE TABLE briefs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,            -- practice | theme
  title TEXT NOT NULL,
  brief TEXT NOT NULL DEFAULT '',
  tag TEXT NOT NULL DEFAULT '',
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE brief_entries (
  brief_id INTEGER NOT NULL REFERENCES briefs(id) ON DELETE CASCADE,
  work_id INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (brief_id, work_id)
);

-- v8 反作弊
CREATE TABLE devices (
  device_hash TEXT PRIMARY KEY,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  user_count INTEGER NOT NULL DEFAULT 0,
  battle_count INTEGER NOT NULL DEFAULT 0,
  flags TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE user_devices (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_hash TEXT NOT NULL REFERENCES devices(device_hash) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_hash)
);
CREATE TABLE risk_flags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,            -- device_shared_vote | device_side_bias | multi_account
  target_type TEXT NOT NULL DEFAULT '',
  target_id INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',   -- open | resolved | dismissed
  created_at INTEGER NOT NULL,
  resolved_at INTEGER NOT NULL DEFAULT 0,
  resolved_by INTEGER NOT NULL DEFAULT 0
);
```

---

## 3. 玩法设计

### 3.1 擂台升级

#### 赛季制

- 赛季长度 28 天。`seasons` 表记录每季。
- 赛季在**读接口前惰性结算**（与 `settleDueBattles()` 同一模式），同时保留每分钟定时巡检。
  - 触发点：`settleDueSeasons()` 在 `/api/ladder`、`/api/battles`、`/api/me` 前调用，与 `settleDueBattles()` 放在同一个 `settle()` 入口里，避免漏调。
- 结算动作：
  1. 写入 `user_seasons` 快照（`rating_before` / `rating_after` / `peak_rating` / `rank_at_close`）
  2. **段位软重置**：`newRating = 1000 + round((oldRating - 1000) * 0.4)`
     - 保留 40% 进度：既避免 ELO 长期通胀，也避免运营期清零的挫败感
  3. `users.season_battle_count = 0`，K 值回到 40
- `users.rating` 始终是"当前赛季实时分"；`user_seasons` 保存历史。
- 排行榜默认当前季，可切换历史季快照。
- 跨赛季的对战仍然计入新赛季。

#### 复仇赛

- 已结束对决可发起复赛，`battles.rematch_of` 指向原局。
- 规则（防刷分）：
  - 同一对用户 **7 天内**的复赛 → **不改变 ELO**（双方 rating 保持不变），积分减半（胜 +50 / 平 +25 / 负 +10）
  - 超过 7 天 → 按普通局完整结算
- 复赛同样受"每人 3 场待应战""每日发起上限"约束。

#### 主题挑战

- 管理员创建 `briefs(kind='theme')`：题目 + 标签 + 时间窗。
- 窗口内发布带该标签的作品即视为参赛（`brief_entries`）。
- 挑战页按点赞排序出榜。
- 冠军一次性 +200 积分（结算时写 `point_logs`，带 `ref_type='brief'`）。

### 3.2 练习场深化

- **诊断任务 / 构图练习 / 主题挑战统一为 `briefs` 表**，用 `kind` 区分赛道。不做两套结构近似的子系统。
- 练习作品可挂到任务下（`brief_entries`）+ 一句"我想问的问题"（`note`）。
- **作品对照**：`works.compare_of_id` → 详情页并排展示"上一版 / 这一版"；前后两版可挂同一 brief。用于展示改片前后。
- 建议采纳只允许 `kind='advice'` 且建议者非作者本人、且非作品作者（修 P0-1）。

### 3.3 社交玩法

- **关注**：`follows` 表 + 关注/取关接口；个人主页显示关注者/关注中计数与最近关注者。
- **消息通知**：`notifications` 表 + 顶栏铃铛 + 未读角标 + `GET /api/notifications` + `POST /api/notifications/:id/read` + 全部已读。
  触发点：评论、回复我的评论、点赞、收藏、建议被采纳、被挑战、对决结束、被关注、活动提醒。
- **策展合集**：用户建合集（标题 + 说明 + 可选封面），往里加**自己的**作品；`visibility` 支持公开/私密；个人主页展示合集卡，点击进入合集视图。

### 3.4 线下玩法

- **签到核销**：主办方在活动页输入签到码或点选报名者，标记 `checked_in_at` + `checked_in_by`；管理员可见全量核销记录。
- **候补队列**：满员时报名进入 `status='waitlist'`，按 `waitlist_at` 排序；有人取消 `going` → **在同一事务内**提升队首为 `going` 并派发通知；候补者可见"第 N 位"。
- **活动作品集聚合**：发布作品时可选关联活动（`works.event_id`）；活动详情页自动聚合该活动关联的作品做成图集。

---

## 4. PWA 电脑端

### 4.1 静态服务路径（必须先改）

v1 的静态白名单是 `server.js:156`：

```js
if (/^\/(css|js|img|assets)\//.test(pathname) || pathname === '/favicon.svg') {
```

**Service Worker 必须位于根路径才能获得 `/` 的 scope**（`/js/sw.js` 只能控制 `/js/`）。因此必须新增：

- `/sw.js` → `public/sw.js`，**必须响应 `cache-control: no-cache`**（Service Worker 更新走 HTTP 缓存，`max-age=300` 会延迟更新生效）
- `/manifest.webmanifest` → MIME `application/manifest+json`
- `/icons/` → PNG 图标

同时 CSP 增加 `worker-src 'self'`。

### 4.2 缓存策略

| 资源 | 策略 | 说明 |
| --- | --- | --- |
| 应用壳（html/css/js/图标/manifest） | 预缓存 | 版本号变更时清理旧 cache |
| 导航请求 | network-first → 回落缓存的 `index.html` | SPA 壳，离线可打开任意 hash 路由 |
| `/uploads/*` | cache-first | 已是 `immutable` |
| `/api/works*`、`/api/tags`、`/api/ladder`、`/api/briefs` | stale-while-revalidate | **只缓存公开内容** |
| `/api/me`、`/api/admin/*`、兑换/报名/通知 | **不缓存** | 避免同设备登录不同账号时串号 |

SW 采用 `skipWaiting` + `clients.claim`，版本号变更后提示用户刷新。

### 4.3 安装引导与桌面通知

- 捕获 `beforeinstallprompt` 事件并暂存，顶栏出现"安装到桌面"按钮，点击触发。
- iOS Safari 无该事件 → 显示"分享 → 添加到主屏幕"图文指引。
- **桌面通知**：应用运行时每 60s 轮询 `/api/notifications`，有新条目时用 Notification API 发本地通知。
- **不做服务端推送**（Web Push + VAPID 密钥体系超出本期范围）。应用未运行时不会收到通知——这是已知边界，写进 README。

### 4.4 图标生成

复用 v1 已有的 Edge CDP 管线（`scripts/shoot.mjs` 的做法）：

- `scripts/make-icons.mjs`：启动无头 Edge → 打开内联 SVG 的 data URL → `Emulation.setDeviceMetricsOverride` 到 192×192 / 512×512 → `Page.captureScreenshot` → 存 PNG
- 额外生成 `maskable` 版本（安全区内缩放）
- 零新依赖，与 `shoot.mjs` 同源

### 4.5 宽屏优化

- ≥1440px：发现页 5 列瀑布流；作品详情右侧信息栏常驻（已有 sticky，补充断点）
- 快捷键：`/` 聚焦搜索、`g a` 擂台、`g e` 活动、`g m` 我的、`?` 快捷键帮助
- 键鼠操作补齐：卡片 hover 显示快捷操作、列表项支持键盘上下选择

---

## 5. 稳定性

### 5.1 修缺陷

#### P0-1 积分刷分（最高优先级）

`POST /api/works/:id/best-advice` 改为三道校验 + 幂等记账：

1. 目标评论必须 `kind='advice'`（普通评论不可采纳）
2. 建议者不能是作品作者（操作者恒为作品作者，故"不可自采纳"与"不可采纳自己写的建议"是同一条）
3. 作品尚未被采纳过 —— **以 `works.best_advice_id` 为准，不再依赖 `comments.is_best` 标记**

记账与冲正：

- 采纳成功 → `works.best_advice_id = commentId`、`best_advice_awarded = 1`
- 建议者删除已被采纳的建议 → 写一条 **负向** `point_logs`（`ref_type='best_advice'`, `ref_id=commentId`）冲正那 30 分，并把 `works.best_advice_id` 置空（允许重新采纳）
- 删除非被采纳的建议 → 不影响积分

#### P1-1 对决级联删除

见 §2.3：作品改软删除，外键不再级联。已结算战绩与配图全部保留。

#### P2-1 畸形编码

`lib/util.js` 增加 `safeDecode(str)`：捕获 `URIError` 返回 `null`。路由参数解码失败 → 400；静态路径解码失败 → 404。

#### comment_count 过滤

`comments.create` / `comments.remove` 的重算 SQL 加 `status='published'`。

### 5.2 服务端加固

- **优雅退出**：`SIGINT`/`SIGTERM` → 停止接受新连接 → 等待 in-flight 请求完成（最多 10s）→ `PRAGMA wal_checkpoint(TRUNCATE)` → 关闭数据库 → 退出。
- **结构化日志**（`lib/log.js`）：每请求一行 JSON（`reqId`/`method`/`path`/`status`/`ms`/`user`/`ip`）；错误带堆栈单独落 stderr；可选 `GUANGYU_LOG_FILE` 写文件。
- **健康检查**：`/api/health`（存活，永不依赖 DB）+ `/api/ready`（就绪，检查 DB 并抽样 `PRAGMA integrity_check`）。
- **全局兜底**：`uncaughtException` / `unhandledRejection` → 记录 → 优雅退出（交给进程管理器重启）。
- **限流抽象**：`createRateLimiter(store)`，默认内存实现，接口留出换网关/Redis 的位置。
- **存储抽象**（`lib/storage.js`）：`save(key, buffer)` / `remove(url)` / `url(key)`。默认 `LocalStorage` 写 `data/uploads/`；换对象存储只改实现，不动业务代码。
- **多尺寸上传**：客户端生成 3 尺寸（1800 / 1080 / 480），服务端存 `file` / `file_md` / `thumb`，前端用 `srcset`。发布接口体积约 +40%，需同步调 `body limit` 与前端压缩参数。
- **积分规则改造**：`awardPoints` 的 `MAX(0, points + ?)` 截断会破坏对账不变量（见 §5.4）。改为：余额照常截断到 0，同时补写一条同额负向流水，使 `SUM(point_logs.delta) == SUM(users.points)` 恒成立。

### 5.3 反作弊

#### 设备指纹

- 前端生成 `deviceId`（`crypto.randomUUID`）存 `localStorage`，随写操作与投票请求带 `X-Device-Id` 头。
- 服务端计算 `device_hash = HMAC-SHA256(secret, deviceId + UA + Accept-Language)`。
- `secret` 来自 `GUANGYU_SECRET`；缺省时生成随机密钥持久化到 `data/.secret`（保证重启后指纹稳定）。
- 写入 `devices` 与 `user_devices` 表。

#### 投票聚集检测

三条规则，命中即写 `risk_flags`：

| 规则 | 条件 | 标记对象 |
| --- | --- | --- |
| 同局共享设备 | 同一 battle 内 ≥3 个不同用户共享 `device_hash` | 该对决 |
| 侧向偏置 | 同一 `device_hash` 在 ≥5 局中 100% 站同侧 | 该设备 |
| 多账号 | 同一 `device_hash` 对应 ≥3 个账号 | 该设备 |

#### 后台风控看板

`/admin/risk` 列出可疑对决与设备，可执行：作废该局（不计 ELO、退回积分）、封禁设备、标记已处理。所有动作写入 `modlogs`。

### 5.4 审核与监控

- **审核队列**：v1 的 `modlogs` 只有记录没有队列。把 `action='review'` 的内容正式入队（与 `reports` 并列），后台可处理、可一键下架。
- **统计看板**新增：日活、新增对决数、投票参与率、可疑对决数、**积分对账差额**。
  - 对账不变量：`SUM(point_logs.delta) - SUM(users.points)` 应恒为 0。
  - 当前 `awardPoints` 用 `MAX(0, points + ?)` 兜底，所以当用户积分不足以承受扣分时，实际余额被截断为 0 而流水记了完整负数——**差额恰等于历史上被截断的总量**。这个差值从 0 开始只增不减，正是需要暴露的信号。
  - 修复方式见 §5.2 的积分规则改造：截断时补写一条同额负向流水，使不变量恒成立。

### 5.5 备份

`scripts/backup.mjs`：

- 用 `VACUUM INTO`（已验证可用，SQLite 一致性快照）生成 `data/backups/<ts>/app.db`
- 复制 `data/uploads/` 到同目录
- 保留最近 N 份（默认 14），旧的由管理员清理
- 配 cron / 计划任务即可

### 5.6 测试

| 文件 | 内容 |
| --- | --- |
| `scripts/test-unit.mjs`（新） | `node:test` + `node:assert`（已验证内置可用）：ELO 计算、赛季重置、moderation 三级处置、候补提升、指纹计算、积分冲正 |
| `scripts/test-api.mjs`（扩） | 从 98 扩到 200+ 断言，覆盖全部新接口与新不变量；保持"自己创建、自己清理" |
| `scripts/shoot.mjs`（扩） | 新增页面截图、宽屏断点（1440/1920）、**PWA 离线场景**（SW 激活后断网再导航，断言页面仍渲染） |
| `npm test` | 同时跑 unit + api |

---

## 6. 实施顺序

一个大版本内分 10 步，**每步结束测试保持绿灯**：

1. **地基**：`migrations.js` + 存储抽象 + 结构化日志 + 优雅退出 + 路由/视图拆分骨架（行为不变，98/98 仍绿）
2. **修缺陷**：P0-1 / P1-1 / P2-1 / comment_count
3. **稳定化**：`/api/ready`、备份脚本、限流 store 接口、多尺寸上传
4. **反作弊**：设备指纹 + `risk_flags` + 后台风控看板
5. **玩法 A**：赛季制 + 复仇赛 + 主题挑战
6. **玩法 B**：命题（诊断/构图练习）+ 作品对照
7. **玩法 C**：关注 + 消息通知 + 策展合集
8. **玩法 D**：签到核销 + 候补队列 + 活动作品集
9. **PWA**：manifest + 图标 + SW + 安装引导 + 桌面通知 + 宽屏优化
10. **收尾**：测试扩展 + README/HANDOFF 更新

---

## 7. 明确不做

- 服务端推送（Web Push / VAPID 密钥体系）
- 对象存储实际接入（只留 `lib/storage.js` 接口）
- 算法信息流、图库交易、泛内容（v1 原有约束）
- 完整行为风控与自动封禁（只标记 + 人工处置）
- 多人实时协作编辑
- SSR / 服务端渲染

---

## 8. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 软删除影响面广（作品/评论的列表、计数、后台视图） | 回归风险 | 第 2 步单独交付并全量重跑 22 页截图巡检；`comment_count` 过滤同步修正 |
| 3 尺寸上传使发布体积 +40% | 请求体超限 | 同步调 `body limit` 与前端压缩参数；`processImage` 增加尺寸档位测试 |
| 数据迁移不可逆 | 数据损坏 | 动数据前先跑 `scripts/backup.mjs`；迁移设计为幂等；记录回滚步骤 |
| 赛季重置可能一次洗掉大量用户的段位 | 用户挫败 | 用 40% 软重置而非清零；结算前 3 天在后台显示预告 |
| PWA 缓存导致登录态串号 | 安全/体验 | `/api/me` 与 `/api/admin/*` 明确不缓存；退出登录时清空 SW 缓存中的 API 响应 |
| 设备指纹误判（家庭共用设备） | 无辜用户被标记 | 只标记不封禁；风控看板提供"忽略"操作；封设备需管理员显式操作 |

---

## 9. 验收标准

- `node scripts/test-unit.mjs` 全部通过
- `node scripts/test-api.mjs` 200+ 断言全绿
- `node scripts/shoot.mjs` 全部页面零前端错误（含新增页面与宽屏断点）
- PWA：可安装、独立窗口、断网可浏览已看过的作品与页面壳
- P0-1 的三条刷分路径全部返回 4xx 且积分不再增长
- 删除作品后，已结算对决仍可在历史中查到，配图仍可显示
- `node scripts/backup.mjs` 产出的快照可通过 `PRAGMA integrity_check`
- `SUM(point_logs.delta) == SUM(users.points)` 对账差额为 0

---

## 10. package.json 脚本

v1 的 `scripts` 只有 `test` 与 `shots`，v2 扩展为：

```json
{
  "scripts": {
    "start": "node server.js",
    "seed": "node scripts/seed.mjs",
    "seed:reset": "node scripts/seed.mjs --reset",
    "test": "node scripts/test-unit.mjs && node scripts/test-api.mjs",
    "test:unit": "node scripts/test-unit.mjs",
    "test:api": "node scripts/test-api.mjs",
    "shots": "node scripts/shoot.mjs",
    "icons": "node scripts/make-icons.mjs",
    "backup": "node scripts/backup.mjs"
  }
}
```

`npm test` 仍然零依赖运行（`node:test` 是内置模块，不需要 `npm install`）。

---

## 11. 本文档的变更记录

| 日期 | 版本 | 说明 |
| --- | --- | --- |
| 2026-11-14 | v2 初稿 | 基于 v1 验证报告的 P0-1 / P1-1 / P2-1 缺陷与用户决策（单一大版本、离线可读、上千人规模、模块化拆分、设备指纹+聚集检测、本地磁盘+存储抽象）撰写 |
