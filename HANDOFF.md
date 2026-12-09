# HANDOFF · 光屿 Lumen 开发交接

> ⚠️ **这份文档写于 v1 时代，部分内容已过期**（例如"基线 98/98"、目录结构未含迁移/积分模块与桌面/手机端）。
> **v2 的当前状态、环境铁律、不可破坏的不变量与陷阱清单，一律以 [`AGENTS.md`](AGENTS.md) 为准。**
> 本文档仅作 v1 背景参考。

> 给接手的人或 AI：这是一份完整的工程交接说明。
> 目标不是"介绍产品"，而是让你在 10 分钟内知道**代码怎么跑、改哪里、别碰坏什么**。

---

## 0. 如果你是一个 AI 助手，先读这三条

1. **零依赖是硬约束**：不要 `npm install`，不要引入 React/Vue/构建工具/Tailwind，除非用户明确要求。服务端只用 Node 内置模块（含 `node:sqlite`），前端是原生 ES Module + 手写 CSS。
2. **改完必须跑测试**：`node scripts/test-api.mjs`（需服务已启动），当前基线 **98 / 98 通过**。任何接口改动都要同步补断言。
3. **数据库是单文件 SQLite**：`data/app.db`。加字段用 `ensureColumn()` 迁移（见 `lib/db.js` 顶部），不要删库重建；演示数据用 `node scripts/seed.mjs --reset` 重建。

---

## 1. 跑起来

```bash
node server.js          # http://127.0.0.1:4173
node scripts/seed.mjs   # 灌演示数据（已有数据会跳过）
node scripts/seed.mjs --reset   # 重建演示数据
```

| 账号 | 密码 | 角色 |
| --- | --- | --- |
| `admin` | `guangyu2026` | 管理员 |
| `lin` / `chen` / `miya` / `zhou` | `guangyu2026` | 普通用户 |

环境变量：

| 变量 | 作用 |
| --- | --- |
| `PORT` / `HOST` | 监听地址，默认 4173 / 127.0.0.1 |
| `GUANGYU_DATA` | 数据目录（默认 `./data`） |
| `GUANGYU_DB` | 数据库路径 |
| `GUANGYU_DEV_LIMITS=off` | 关闭限流（测试用，别在生产开） |
| `GUANGYU_SECURE_COOKIE=1` | Cookie 加 Secure（上 HTTPS 后开） |

验证：

```bash
# 终端 1
PORT=4199 GUANGYU_DEV_LIMITS=off node server.js
# Windows: $env:PORT=4199; $env:GUANGYU_DEV_LIMITS='off'; node server.js

# 终端 2
BASE=http://127.0.0.1:4199 node scripts/test-api.mjs   # 断言
node scripts/shoot.mjs                                  # 全页截图 + 前端报错捕获
node scripts/tour.mjs lin "/#/arena?tab=mine" 22-mine    # 单页实景截图
```

---

## 2. 目录与职责

```
server.js            HTTP 服务：路由表、鉴权、限流、上传、静态资源、管理接口
lib/
  db.js              建表 + 迁移 + 所有数据访问（users/works/comments/events/...）
  arena.js           擂台：ELO、段位、结算、积分经济、兑换商城
  moderation.js      敏感词引擎：归一化 + 宽松正则 + 三级处置 + 默认词库
  auth.js            scrypt 密码、会话 Cookie、publicUser、注册校验
  util.js            JSON/静态文件/限流/文本清洗/时间
public/
  index.html         壳：顶栏、移动端底部导航、挂载点
  css/app.css        全部样式（设计变量在 :root）
  js/app.js          hash 路由 + 所有主视图 + actions 表 + 表单处理
  js/arena.js        擂台/排行榜/商城视图 + arenaActions（通过 configureArena 注入上下文）
  js/ui.js           esc/弹窗/toast/时间格式化/图片压缩
  js/api.js          fetch 封装，统一错误
scripts/
  seed.mjs           演示数据（用户/作品/评论/活动/对战/奖品）
  test-api.mjs       98 项端到端断言
  shoot.mjs          无头 Edge 全页截图 + 捕获前端异常
  tour.mjs           指定用户 + 指定页面截图
  make-images.py     程序化生成 12 张作品图 + 2 张练习图（Pillow/numpy）
docs/
  产品方案.md        定位、机制设计（含 4.5 章练习场与擂台）、商业化、合规
  社区公约.md        用户协议级别的社区规则
```

**请求链路**：`server.js` 的 `add(method, pattern, handler, opts)` 注册路由 → `dispatch()` 统一处理静态资源、CORS/Origin、鉴权（`opts.auth: 'user' | 'admin'`）、请求体解析（`opts.limit`）、错误映射。handler 返回对象即被包装成 `{ok:true, ...}`。

---

## 3. 数据模型

SQLite，WAL 模式。所有时间戳是 **毫秒**。

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| `users` | `rating`(默认1000) `points` `wins` `losses` `battle_count` `role` `status` | 段位分与积分经济 |
| `sessions` | `token` `user_id` `expires_at` | 30 天，Cookie `gy_session` |
| `works` | `kind`(`showcase`\|`practice`) `status` `like_count` `comment_count` `tags`(JSON) | 作品与练习共用一张表 |
| `comments` | `kind`(`comment`\|`advice`) `is_best` `helpful` | 建议是评论的一种 |
| `comment_helpful` | `(comment_id,user_id)` 主键 | 每人每条只能点一次 |
| `battles` | 状态机 + `work_a/work_b` + `votes_a/votes_b` + 段位前后值 | 见下 |
| `battle_votes` | `(battle_id,user_id)` 主键 | 一人一票 |
| `point_logs` | `delta` `reason` | 积分流水，可对账 |
| `rewards` / `redemptions` | `cost` `stock` / `contact` `status` | 商城与履约 |
| `events` / `event_signups` | 容量、签到码 / 唯一约束 | 线下活动 |
| `reports` / `moderation_logs` / `lexicon` | — | 治理 |

**对战状态机**

```
pending --accept--> voting --48h/结算--> finished
   └--decline--> declined
   └--72h 未应战--> expired
```

- `pending`：只有 `work_a`（挑战方作品）
- `voting`：`work_b` 就位，`ends_at = accepted_at + 48h`，记录双方 `rating_*_before`
- `finished`：写入 `winner_id`、`rating_*_delta`、`points_a/b`

---

## 4. 关键不变量（改代码时别破坏）

1. **作品可见性**：列表只查 `works.status='published'` 且作者 `status='active'`；练习作品只在 `kind=practice` 时出现。
2. **擂台结算幂等**：`finishBattle()` 只在 `status='voting'` 时执行；`settleDueBattles()` 会被服务启动、每分钟定时、以及读接口前反复调用，必须保持幂等。
3. **ELO 零和**：`deltaB = -deltaA`，K 值 40/32/24 按场次递减。不要单边加/减分，否则天梯会通胀。
4. **积分发放点**（唯一来源 `POINT_RULES`）：
   - 发布作品 +5，发布练习 +10
   - 给建议 +3（仅练习作品，且不能是作者本人）
   - 建议被采纳 +30（每件作品只能采纳一条）
   - 擂台 胜 +100 / 平 +50 / 负 +20
   - 兑换为负数；取消兑换自动退回
5. **盲投**：`revealed = 有我的票 || 已结束 || 我是参赛方`。任何在 `voting` 阶段向非参与者暴露作者信息的改动，都会让玩法失效。
6. **敏感词打码必须回写原文**：`moderation.filter()` 在归一化后的 `scan` 上算区间，但替换要作用于原始 `text`，否则 `ISO 3200` 会变成 `ISO 32oo`（历史 bug，已有测试）。
7. **删除要同步**：删作品 → 删文件 + 级联；删评论 → 重算 `works.comment_count`；不删会留下僵尸数据。
8. **所有写接口**都要 `originAllowed()`（已由 `dispatch` 统一做）+ `auth` + 限流（`limiter()`）。
9. **账号封禁**：`currentUser()` 对 banned 返回 null，等于强制下线。

---

## 5. API 速查

```
POST   /api/auth/register | login | logout
GET    /api/me                     → user, tier, tiers, stats, points 流水
PATCH  /api/me                     → 昵称/简介/头像色
GET    /api/works?kind=&sort=&tag=&q=&page=&author=
POST   /api/works                  → {image,thumb,width,height,kind,...}
GET    /api/works/:id              → work, bestAdvice
DELETE /api/works/:id
POST   /api/works/:id/like | bookmark
GET    /api/works/:id/comments
POST   /api/works/:id/comments     → {content, parentId?, kind:'comment'|'advice'}
DELETE /api/comments/:id
POST   /api/comments/:id/helpful
POST   /api/works/:id/best-advice  → {commentId}
GET    /api/tags?kind=
GET    /api/users?q=&limit=        → 选对手
GET    /api/users/:id
GET    /api/battles?scope=arena|mine|history
POST   /api/battles                → {opponentId, workId, message?}
GET    /api/battles/:id
POST   /api/battles/:id/accept     → {workId}
POST   /api/battles/:id/decline
POST   /api/battles/:id/vote       → {side:'a'|'b'}
GET    /api/ladder
GET    /api/me/works | /api/me/points | /api/me/bookmarks | /api/me/events
GET    /api/rewards
POST   /api/rewards/:id/redeem     → {contact}
GET/POST /api/events ... POST /api/events/:id/signup
POST   /api/reports
---
GET    /api/admin/stats | works | reports | lexicon | modlogs | users | events
POST   /api/admin/works/:id/status
POST   /api/admin/lexicon          PATCH/DELETE /api/admin/lexicon/:id
POST   /api/admin/test-text        → 词库在线测试
POST   /api/admin/reports/:id      → 处理举报（可下架）
PATCH  /api/admin/users/:id        → 封禁/角色
GET/POST /api/admin/rewards        PATCH/DELETE /api/admin/rewards/:id
GET    /api/admin/redemptions      POST /api/admin/redemptions/:id
POST   /api/admin/battles/:id/settle → 强制结算
```

错误返回统一 `{ok:false, error:"中文提示"}`；抛出带 `status` 的错误即可被映射成对应状态码（推荐用 `HttpError`）。

---

## 6. 前端约定

- **无构建**：改完刷新即可，没有热更新、没有打包。
- **CSP 禁止内联脚本**：不要写 `onclick="..."`，也不要用内联 `<script>`。所有交互走 `data-action="xxx"` + `document.addEventListener('click')` 委托，处理函数在 `app.js` 的 `actions` 表和 `arena.js` 的 `arenaActions`（通过 `Object.assign` 合并）。
- **所有用户内容必须 `esc()`**：`esc()` 在 `ui.js`，缺失就是 XSS。
- **图片懒加载**：卡片用 `data-fade` + `hydrateImages(root)`，否则图片一直透明。
- **路由**：hash 路由，`parseHash()` → `render()`；每次 render 会重新拉 `/api/me` 校准登录态。
- **共享状态**：`state`（user / feed / upload / admin）在 `app.js`；`arena.js` 通过 `configureArena({refresh, getUser, login})` 拿上下文，避免循环依赖。
- **样式**：所有颜色/字号走 `:root` 变量；移动端断点 960 / 720 / 420；底部导航在 720 以下出现。

---

## 7. 测试与验证

`scripts/test-api.mjs` 结构：`ok(条件, 名称, 附加信息)` 计数，按模块分段（基础 / 游客 / 登录 / 敏感词 / 发布 / 点赞 / 活动 / 举报 / 管理员 / 练习场 / 擂台 / 商城 / 清理）。加断言时保持"自己创建、自己清理"的原则。

`scripts/shoot.mjs`：无头 Edge + CDP，登录两个账号，遍历 20+ 页面截图，同时监听 `Runtime.exceptionThrown` 和控制台 error——**前端报错会以非零码退出**。

`scripts/tour.mjs <user> <hashPath> <name>`：指定页面实景截图，调试单个页面很快。

---

## 8. 已知限制与下一步优先级

**P0（不做会烂）**
- 擂台反作弊：设备指纹、同 IP/设备投票聚集检测、异常曲线告警、赛季重置、刷分回收。
- 内容审核接第三方：文本 + 图片（涉黄涉政暴恐、二维码），自建词库只能兜底。
- 积分对账：`point_logs` 已有，但没有核对任务与人工审核流程。

**P1（留存）**
- 关注关系 + 消息通知（评论/点赞/被挑战/建议被采纳）。
- 活动签到核销（扫码）、候补队列、活动作品集自动聚合。
- 图片对象存储 + 多尺寸 + CDN（当前 base64 JSON、单机磁盘）。

**P2（增长）**
- 微信小程序（复用同一套 API）、微信登录。
- 搜索优化（拼音、器材）、编辑精选/专题。

**明确不做**：算法信息流、图库交易、泛内容。

---

## 9. 常见坑

1. **`node:sqlite` 绑定值**只接受 string / number / bigint / null / Uint8Array。布尔要转 `0/1`；传对象会报 `Provided value cannot be bound to SQLite parameter N`（曾因把 `ctx.user` 对象传给 `events.byId` 触发）。所有 `viewerId` 入参都在 `shape*` 里做了 `Number()` 兜底。
2. **严格模式**：ESM 里不能用 `arguments.callee`（历史 bug）。
3. **请求体上限**：发布作品 12 MB（base64），其他多为 8–256 KB。改大小时同步前端压缩参数。
4. **SQLite 并发**：写操作包 `transaction()`；WAL 下多进程可读，但别两个实例同时跑 seed。
5. **图片格式**：只校验 JPG/PNG/WebP 魔数；HEIC 需前端先导出。
6. **Windows 控制台中文乱码**只是显示问题，文件是 UTF-8。
7. **限流是进程内内存**：多实例部署要上移到网关；测试时用 `GUANGYU_DEV_LIMITS=off`。

---

## 10. 品牌与文案调性

深色底 + 琥珀色（`--amber: #e0a75e`）+ 衬线标题（宋体/Georgia）。文案克制、具体、不说教：

- ✅ "拍糊了、构图塌了、后期翻车了，都可以放这里。只问问题，不评判人。"
- ❌ "欢迎来到光屿！快来分享你的精彩瞬间吧！"

练习场与擂台是产品的两个差异化钩子，改文案时别把练习场写成"打分/排名"，也别把擂台写成"投票抽奖"。

---

## 11. 交接检查清单

- [ ] `node server.js` 能起，`/api/health` 返回 ok
- [ ] `node scripts/seed.mjs --reset` 成功，首页 12 件作品 + 2 件练习
- [ ] `node scripts/test-api.mjs` 98/98
- [ ] `node scripts/shoot.mjs` 无前端错误
- [ ] 用 `lin` 能应战、投票、兑换；用 `admin` 能进后台
