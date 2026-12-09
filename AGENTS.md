# AGENTS.md · 光屿 Lumen

> **给任何接手这个仓库的 AI 助手（含子代理）**：这份文件是常驻记忆。
> 读完它你应该能立刻知道——现在是什么状态、哪些事已经做完、哪些还没做、哪些坑不要再踩。
>
> 上游文档（细节看这里，本文件不重复）：
> - `AI-HANDOFF.md` — 交接说明（架构、环境、踩坑全集）
> - `docs/superpowers/specs/2026-11-14-lumen-v2-design.md` — **v2 设计文档（唯一权威规格）**
> - `docs/superpowers/plans/2026-11-14-lumen-v2.md` — 实施计划（Task 1–12 逐步骤）
> - `.superpowers/sdd/2026-11-14-lumen-v2/progress.md` — **决策与踩坑账本（第一优先读）**
> - `.superpowers/sdd/2026-11-15-lumen-packaging/progress.md` — 打包子项目账本
> - `docs/产品方案.md` / `docs/社区公约.md` / `docs/分发说明.md`
> - **`docs/需求提炼-游伟的建议.md`** — 干系人（游伟）提出的 7 个批次建议
> - **`docs/需求评审-游伟建议的7个批次.md`** — **上述建议的评审与重排（动手前必读）**
>
> ⚠️ `HANDOFF.md` 是 **v1 时代**的文档，部分内容已过期（如"基线 98/98"），仅作 v1 背景参考。

---

## 0. 三十秒速览

**光屿 Lumen** = 摄影社区 Web 应用（零依赖 Node.js）。四条玩法线：
**作品流** · **擂台**（单张作品 1v1 盲投，ELO 排位）· **练习场**（烂片求诊断）· **线下活动**。
外加**积分商城**与**管理后台**。

- **v1**（`master`）= 我交付给用户的原型，已验证 98 断言 / 22 页截图零前端错误。
- **v2**（`feat/lumen-v2`）= 当前分支：① 修 v1 缺陷 ② 桌面端 + 手机端可安装应用 ③ 加新玩法 ④ 稳定性加固。

**当前进度**：缺陷修复 ✅ · 桌面 .exe ✅ · Android .apk ✅ · 玩法与合规批次 ✅（私信/@、关注/合集、i18n、图形验证码、短信+找回密码、实名认证、存储+多尺寸+GC、原图下载+门槛、改密+注销、协议三件套、图片审核接入位+先审后发、生产模式、备份可恢复） · **加固进行中**：Task 6（结构化日志 + 优雅退出）✅ → `/api/ready` + 反作弊 ⬜

---

## 1. 仓库地图与分支纪律

| 路径 | 内容 |
| --- | --- |
| 本仓库根目录 | **v2 工作分支 `feat/lumen-v2` — 干活在这里** |
| 另一个 worktree（v1 基线） | `master`，**只读参考，别改** |

> 上面这行原本写的是作者本机的绝对路径（`E:\codex\guangyu-src\...`）。
> 换成通用说法 —— 换台机器 clone 下来照样能用。
> 本机的具体路径见 `docs/本机环境.md`（不在仓库里）。

两者是同一个 git 仓库的两个 worktree。`master` 保持在 v1 基线 `e98e04a` 作回滚点。

- **不要合并到 master。**
- 迁移版本号纪律：**下一个可用号是 v18**（v1–v17 已占用：baseline / point-ledger / best-advice-ledger / work-soft-delete / … / v14 anti-cheat / v15 season-rematch / v16 briefs / **v17 video-aigc-lanes**）。写迁移前先 `SELECT MAX(version) FROM schema_migrations` 确认，**永不修改已发布版本的 `up()`**（`validateMigrations()` 对重复版本号抛错，服务直接起不来）。
- `.superpowers/` 被 git 忽略但**本地存在**，是恢复进度的关键，**务必保留**。

### 当前模块清单（`lib/` 19 个 · `routes/` 20 个 · `public/js/` 5 个 + `views/` 5 个 · `scripts/` 9 个）

```
server.js             232 行   HTTP 框架：静态资源、路由匹配、鉴权、限流、优雅退出、启动
routes/
  index.js            聚合入口：registerAll(add) 按顺序注册 20 个领域模块
  shared.js           共享层：lib 符号再导出 + 跨段 helper（moderator/limiter/guardText/…）
  auth.js             验证码 / 注册 / 登录 / 退出
  legal.js            协议文件 / 当前用户 / 改密码 / 注销
  works.js            作品浏览与下载
  uploads.js          上传票据 / 发布 / 删除 / 下架原语 / 点赞收藏
  comments.js         评论 / 有帮助 / 最佳建议
  users.js  usersearch.js   用户主页 / 用户检索
  events.js           线下活动
  arena.js            擂台（PK）/ 赛季榜 / 复赛
  briefs.js           命题（主题挑战 / 练习场命题）
  rewards.js          兑换商城 / 积分
  reports.js          举报
  social.js           私信 / 拉黑 / 通知
  sms.js              手机号与短信
  follows.js          关注
  curations.js        策展合集
  realname.js         实名认证
  admin.js            管理后台
  risk.js             风控看板
  moderation.js       作品审核 / 举报管理 / 用户管理 / 活动与奖励管理
lib/
  db.js              连接、PRAGMA、通用数据访问（works/comments/events/battles/users/...）
  migrations.js      版本化迁移数组 + runMigrations/currentVersion/ensureColumn
  points.js          积分账本：awardPoints/reversePoints（原子相对更新 + 配平流水）
  arena.js           擂台：ELO、段位、结算、积分规则、兑换商城、复赛规则
  season.js          赛季：28 天周期、段位软重置、快照、榜单
  brief.js           命题：主题挑战（自动按标签收作品 + 点赞出榜 + 冠军 +200）
  moderation.js      敏感词引擎（归一化 + 宽松正则 + 三级处置 + 默认词库）
  auth.js            scrypt 密码、会话 Cookie、publicUser
  util.js            JSON/静态文件/限流（store 抽象）/文本清洗/safeDecode
  storage.js         存储抽象：本地磁盘 / 对象存储（预签名 URL + 客户端直传）
  gc.js              孤儿上传文件回收（引用集合含 curations.cover）
  social.js          私信 / @提及 / 拉黑 / 限流 / 通知基础
  log.js             结构化日志（每请求一行 JSON）+ 优雅退出日志
  captcha.js         图形验证码（服务端生成 SVG + session，点阵字库）
  sms.js             短信验证码（可插拔 provider：local 日志 / smsbao / aliyun）
  pii.js             实名认证 PII 加密（身份证号密文 + 哈希 + 脱敏 + 审计）
  legal.js           用户协议 / 隐私政策 / 社区公约正文与版本号
  imagecheck.js      图片审核接入位（provider 骨架；没配就明确返回"未审"，不假装通过）
public/js/
  app.js             hash 路由 + 主题/语言 + actions 表 + 表单处理 + 管理后台视图
  views/             视图模块（各导出 render(container, params, ctx)，互不 import）
    feed.js  work.js  upload.js  profile.js  briefs.js
  arena.js           擂台/排行榜/商城视图 + arenaActions（configureArena 注入上下文）
  i18n.js            前端文案词典（中/英）+ 语言切换
  ui.js              esc/弹窗/toast/时间格式化/图片压缩
  api.js             fetch 封装，统一错误
scripts/
  seed.mjs  test-api.mjs  test-unit.mjs  shoot.mjs  tour.mjs  make-images.py
  ensure-server.mjs（服务托管，幂等自检）· init-prod.mjs（生产空库初始化）
  restore-db.mjs（备份恢复）
desktop/             Electron 桌面端（main.js 用 ELECTRON_RUN_AS_NODE 跑原样 server.js）
mobile/              Capacitor Android（纯客户端壳，填服务器地址）
```

---

## 2. 硬约束（违反 = 破坏产品定位）

1. **零 npm 依赖**（服务端）、**无构建步骤**、**原生 ES Module**（前后端都是）。
   → 不要 `npm install` 业务依赖，不要引 React/Vue/打包器/Tailwind。
   → `desktop/` 和 `mobile/` 是独立的、允许有依赖的打包工程，与主应用隔离。
2. **Node ≥ 22.5**（用内置 `node:sqlite`）。本机是 v26.13.1。
3. **单文件 SQLite**（WAL 模式）。迁移走 `lib/migrations.js`，不手改库。
4. **CSP 禁内联脚本** → 前端一切交互走 `data-action="xxx"` + 事件委托，**不写 `onclick="..."`**，不写内联 `<script>`。
5. **所有用户内容必须 `esc()`**（`public/js/ui.js`），漏了就是 XSS。
6. 明确不做：算法信息流、图库交易、泛内容、服务端推送（Web Push/VAPID）、真实对象存储接入、SSR。

---

## 3. 当前状态

### 3.1 已完成 ✅

**管理员入口（2026-11-30）**

| 项 | 内容 |
| --- | --- |
| 预置管理员 | `scripts/ensure-admin.mjs --phone <手机号>`，幂等创建/重置；口令只进 hash，明文不进仓库。也可只设 `GUANGYU_ADMIN_PHONE` + `GUANGYU_ADMIN_PASSWORD`，服务启动时自动就位 |
| 登录入口 | 登录弹窗第三个标签「管理员」，手机号 + 口令；后端 `POST /api/auth/admin-login` |
| 防抢注 | 注册接口**不再**把「第一个注册的人」变成管理员；管理员只能脚本预置 |
| 防探测 | 错误口令与不存在的账号返回**同一句**文案；双维度限流（IP + 手机号）+ 自适应验证码 |
| 审计 | 每次成功/失败登录写结构化日志（`admin_login` / `admin_login_failed`） |
| 保留策略 | `reset()`/reseed 保留「登录名是手机号」的管理员，不会被测试重置掉（同时归零积分，保住账本不变量） |
| 回归 | 接口测试 +8 条（登录成功/进后台/错误口令/未知号/文案一致/普通用户被拒/注册非管理员/会话恢复） |

> 演示数据里**不再有管理员**：五个演示账号（lin / chen / miya / zhou / admin，口令 `guangyu2026`）
> 全是普通用户，公开口令进不了后台。管理员只由 `scripts/ensure-admin.mjs` 预置。

**视觉重做 D2「素纸」（2026-11-30）**

| 项 | 内容 |
| --- | --- |
| 方向 | D2 素纸：界面零彩色，照片是全站唯一色彩来源；层级只靠 1px 细线 + 字号差 + 留白 |
| 落地 | `public/css/app.css` 一个文件：令牌层重做（§1）、质感层换纸纤维（§18）、新增版式覆盖层（§21） |
| 主题 | 深浅两套都重定义为「素纸 / 夜纸」，琥珀整体退出，强调色改为墨黑 / 纸白反色 |
| 形状 | 按钮与卡片 2px 直角、取消浮起与阴影、单行输入只剩一条底线、标签描边 / 选中反白 |
| 质感 | 胶片颗粒 + 暖光暗角 → 纸纤维噪点（`body::before`，压在内容之下） |
| 约束 | 类名与业务代码一行未改；段位色 `--tc` 仍是唯一外部色值 |
| 规格 | `docs/superpowers/specs/2026-11-30-lumen-paper-d2-design.md` |

> 截图脚本 `shoot.mjs` 打的是 `BASE`（默认 4173）；服务在 4199 时必须显式传 `$env:BASE`，
> 否则截出的是「拒绝连接」错误页（每张图字节数相同即是征兆）。

**v1 三个缺陷全部封死并有回归护栏**

| 缺陷 | 危害 | 修复 | 提交 |
| --- | --- | --- | --- |
| **P0-1 采纳建议 +30 无限刷分** | 练习作品（成本 +10）可产出任意多 ×30 分，直接换商城实物 | 三道校验（必须 `kind='advice'` / 非自采纳 / 未被采纳）+ `works.best_advice_id` 权威记账 + 冲正前校验配对发放 | `fbd1758` `44f7a4b` |
| **P1-1 删作品级联抹掉已结算对决** | 对决记录整条消失但段位积分不回滚 | 作品改软删除（`status='removed'`），`deleted_at` 只首次写 | `790f7b1` `a8f5066` |
| **P2-1 畸形 URL 编码返回 500** | 客户端畸形请求被当服务端故障 | `safeDecode()`：接口 400 / 静态 404 / 畸形 Cookie 项跳过降级游客 / 前端 `decodeSeg` 按字面量降级 | `a731725` `8a47782` `98a3432` |

**顺带打好的地基**（后续全部依赖）

- **版本化迁移系统** `lib/migrations.js`（**4 个版本 v1–v4**，幂等，`validateMigrations` 查重复版本号）
- **可重入事务** `lib/db.js` 的 `transaction()`（嵌套用 `SAVEPOINT`）
- **积分模块独立** `lib/points.js`（原子相对更新 + 余额触底补流水 → 保证 `SUM(point_logs.delta) === SUM(users.points)`）
- **可重复运行的测试套件**（`test-api.mjs` 开头自动 `reseed()`，可连跑任意多次）
- **单元测试** `scripts/test-unit.mjs`（30 用例，`node:test` 内置）

> 实测校正：账本里写的"9 个版本"有误，`lib/migrations.js` 实际是 **16 个**（v1 baseline … v14 anti-cheat /
> v15 season-rematch / v16 briefs），下一个可用号是 **v17**。

**打包分发 ✅**

| 产物 | 路径 | 状态 |
| --- | --- | --- |
| Windows .exe（120.6MB） | `desktop/release-fix/光屿Lumen-Setup-2.0.0.exe` | ✅ 可安装可运行（未签名） |
| Android .apk（3.89MB） | `mobile/android/app/build/outputs/apk/debug/app-debug.apk` | ✅ 构建成功 · **未在真机验证**（本机无 Android 设备） |
| 分发文档 | `docs/分发说明.md` | ✅ |

设计要点：
- 桌面端用 `ELECTRON_RUN_AS_NODE=1` 把**原样的 `server.js`** 跑成子进程 → **业务代码一行未改**
- 数据落 `%APPDATA%\光屿 Lumen\data`，**卸载保留用户数据**（摄影社区里用户作品就是产品本身）
- 手机端是**纯客户端**（填服务器地址 → WebView 打开），因为手机跑不了 Node 服务器
- `node:sqlite` 在 Electron 45（Node 24.22.2）里**可用** → 不必附带 node.exe，省 ~80MB
- APK 包名 `com.lumen.photo` · versionCode 1 / versionName 1.0 · minSdk 24 / targetSdk 36 · **权限只有 INTERNET 一条**

### 3.2 未完成 ⬜

**P1 剩余（纯重构，行为必须不变）**

| Task | 内容 | 状态 |
| --- | --- | --- |
| Task 6 | 结构化日志 `lib/log.js` + 优雅退出（SIGINT/SIGTERM → 停止接新连接 → 等 in-flight ≤10s → `wal_checkpoint(TRUNCATE)` → 关库退出） | ✅ `63fc0e6`（2026-11-22） |
| Task 7 | 存储抽象 `lib/storage.js`（`save(key,buffer)/remove(url)/url(key)`，默认 LocalStorage 写 `data/uploads/`，换对象存储只改实现） | ✅ `bf312f9`（含多尺寸 + 孤儿回收） |
| Task 8 | 路由拆分 `server.js` → `routes/`（每模块导出 `register(add)`，`add`/`opts`/`dispatch` 语义不变） | ✅ `7f83d05`（2026-11-24） |
| Task 9 | 视图拆分 `public/js/app.js` → `public/js/views/`（每模块导出 `render(container, params, ctx)`，视图间不互相 import） | ✅ `9feaf01`（2026-11-24） |
| Task 10 | package.json 脚本 + README/HANDOFF 收尾 | ✅（2026-11-24） |

> `server.js` 已由 2319 行降至 232 行（路由按领域分到 `routes/` 19 个模块）；
> `public/js/app.js` 的发现/作品/发布/主页四个视图已分到 `public/js/views/`。
> 管理后台视图仍留在 `app.js`：它与 `actions` 表耦合最紧，单独拆分会引入循环依赖。

**P2–P8（用户明确要求的新玩法，设计文档 §3 已全部定稿）**

- **P2** ✅ 多尺寸上传（1800/1080/480，列 `file`/`file_md`/`thumb`）· ✅ 审核队列（`GUANGYU_WORKS_REVIEW=1` 先审后发 + 后台放行/驳回）· ✅ 备份（重置前自动备份 + `scripts/restore-db.mjs` 可恢复）· ✅ **反作弊**（设备指纹 `HMAC-SHA256(secret, deviceId+UA+Accept-Language)` + 三条聚集检测 + 后台风控看板，`b231001`）· ✅ **`/api/ready`**（就绪检查：DB + 抽样 `PRAGMA integrity_check`，`4b531e6`）
- **P3** ✅ 擂台升级（赛季制 28 天 · 段位软重置 `1000 + round((old-1000)×0.4)` · 复仇赛 7 天内不改 ELO 积分减半 · 主题挑战 `briefs(kind='theme')`）—— 迁移 v15（`seasons`/`user_seasons`/`battles.rematch_of`/`users.season_battle_count`）与 v16（`briefs`/`brief_entries`），`lib/season.js` + `lib/brief.js`，接口 `/api/season` 与 `/api/briefs`
- **P4** 练习场深化（诊断任务 / 构图练习复用 `briefs` 表的 `kind='advice'` 分支 —— 表已建好，待补「作品对照 `works.compare_of_id`」与建议采纳的 P0-1 修复）
- **P5** 社交玩法：✅ `follows`（关注/取关/粉丝列表）· ✅ `curations`（策展合集）· ⬜ `notifications`（顶栏铃铛 + 未读角标 + 通知中心）
- **P6** 线下玩法（签到核销 / 候补队列同事务提升队首 / 活动作品集聚合 `works.event_id`）
- **P7** PWA 电脑端（manifest + 根路径 `sw.js` + 图标 + 安装引导 + 桌面通知 + 宽屏优化）
- **P8** 测试与文档收尾（接口断言扩到 200+）

> **P7 硬前提**：`/sw.js`、`/manifest.webmanifest`、`/icons/` **不在** v1 静态白名单
> （`server.js` 的 `/^\/(css|js|img|assets)\//`），**必须先改白名单**，否则 Service Worker 拿不到 `/` scope。
> 同时 CSP 要加 `worker-src 'self'`，`/sw.js` 必须 `cache-control: no-cache`。

---

## 4. 环境（构建机）

> 这一节写的是**作者那台机器**的实际情况（网络实测、JDK 路径等）。
> 换机器要重做一遍 —— 但具体路径因机器而异，这里给的是通用写法。

### 4.1 需要手动加 PATH 的东西

```powershell
$env:PATH = 'C:\Program Files\nodejs;' + $env:PATH          # node v26.13.1
$env:PATH = "$env:LOCALAPPDATA\Programs\Git\cmd;" + $env:PATH
$env:JAVA_HOME = '<你的 JDK 21 路径>'                          # Temurin 21.0.13 LTS
$env:ANDROID_HOME = '<你的 Android SDK 路径>'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
```

> 原先这里写的是作者本机的绝对路径，换台机器就失效了 ——
> 现在改成占位符，实际路径放各自的本地笔记里。
> 构建脚本也全部改成读环境变量（`LUMEN_JDK` / `ANDROID_HOME` / `LUMEN_KEYSTORE` …），
> 不再写死任何机器路径。

`npm` / `npx` **必须用 `.cmd` 后缀**（PowerShell 执行策略禁 `.ps1` 垫片，报 UnauthorizedAccess）：
`npm.cmd install --registry=https://registry.npmmirror.com` · `npx.cmd cap sync android`

### 4.2 网络实测（决定了所有绕行方案）

> 以下是作者那台机器的实测结果。换网络环境要重新测 —— 但结论（哪些源要绕、往哪绕）通常通用。

| 源 | 实测 | 结论 |
| --- | --- | --- |
| `services.gradle.org` | **超时**（拉 12MB 都拉不动） | Gradle 发行版必须预置 |
| `mirrors.cloud.tencent.com/gradle` | 6 MB/s | 预置来源 |
| `repo.maven.apache.org` | **0.4 MB/s** | 必须走镜像 |
| `maven.aliyun.com` | 5.1 MB/s | 镜像来源 |
| `dl.google.com` | 5.1 MB/s | 可直连 |
| `registry.npmmirror.com` | 可达 | npm 镜像 |
| GitHub release | 极慢/超时 | Electron / electron-builder 二进制一律走 npmmirror |

**换机器必须重做**：Gradle 发行版预置 + Maven 镜像 init script。

- Gradle 发行版已预置解包：`%USERPROFILE%\.gradle\wrapper\dists\gradle-8.13-all\54h0s9kvb6g2sinako7ub77ku\gradle-8.13\`
  缓存目录名 = `base36(MD5(distributionUrl))` → 放对 zip 即可，**不用改任何配置**
- Maven 镜像：`%USERPROFILE%\.gradle\init.d\mirrors.gradle`（全局替换仓库源为阿里云）
- Android 许可：`sdkmanager.bat` 的交互提示**喂不进输入**（PowerShell 管道、`cmd /c` 循环都试过）
  → 直接写 `<sdk>/licenses/android-sdk-license` 等哈希文件

### 4.3 服务托管铁律（血泪教训，别再踩）

1. **用 `node scripts/ensure-server.mjs` 起服务**（幂等：已在跑就不重复起，死了就拉起）：

   ```powershell
   $env:PATH = 'C:\Program Files\nodejs;' + $env:PATH
   cd <仓库根目录>
   node scripts/ensure-server.mjs --port 4199     # 起 / 查
   node scripts/ensure-server.mjs --stop          # 停
   ```

   它用 Node 的 `detached: true` + `unref()` 起**独立进程组**，并把 PID 写到
   `E:\codex\verify\lumen-server.pid`，日志仍重定向到 `server.log` / `server.err.log`。

   > ⚠️ **2026-11-19 实测更正**：交接文档说「`Start-Process` 就能脱离会话」——
   > **不可靠**。用 `Start-Process` 起的服务活了约 70 分钟后**被静默杀掉**
   > （`server.err.log` 为空、无崩溃栈，同机其他 node 进程仍存活）。
   > 本机会话超时机制会清扫**整棵进程树**，`Start-Process` 也不例外。
   > `ensure-server.mjs` 用 `detached` 进程组规避这一点；**但仍需定期查健康**——
   > 跑测试前先 `ensure-server.mjs`，它会自己判断要不要拉起。

2. **子代理一律不得 kill / 重启 4199**。改了 `server.js` 由主控重启。子代理在自己会话里起的服务会随任务结束被杀 → 后续 ECONNREFUSED。

3. **同一时间只跑一个接口测试套件**。两个子代理并发跑，两边 `reseed()` 都清空重建同一个 DB → 互相踩。

4. **重启脚本一律内联命令**，不要写 `.ps1`（本机执行策略禁止）。

### 4.4 验证命令与基线

```powershell
$env:BASE='http://127.0.0.1:4199'
node scripts/test-api.mjs      # 基线 243 断言 / 0 失败
node scripts/test-unit.mjs     # 基线 89 用例 / 0 失败
node scripts/shoot.mjs         # 22 页截图巡检，期望零前端错误（非零码退出）
node scripts/tour.mjs lin "/#/arena?tab=mine" 22-mine   # 单页实景截图
```

**每个 Task 结束跑一次全量测试，别攒到最后。**

---

## 4.5 干系人需求队列（2026-11-19 追加）

游伟（干系人）提了 7 个批次建议 → 已评审 → 见 `docs/需求评审-游伟建议的7个批次.md`。
**评审结论：原文档技术事实全部属实（7 条核对通过），但有 3 处认知偏差、4 个缺口、1 处重大合并。**

| 批次 | 内容 | 评审后的处置 |
| --- | --- | --- |
| D1 | 存储抽象 / 对象存储 | **= v2 计划 Task 7，是同一件事，不要做两遍**。扩展 Task 7 一次做完 |
| C1/C2/C3/C4 | 缩略图 / 云盘分享 / 下载 / 下载门槛 | 依赖存储抽象。**C4 重构定位**为「摄影师自主设置原图下载门槛，积分归摄影师、平台不抽成」 |
| A1/A2 | 私信 / @提及 | **必须捆绑拉黑 + 私信举报（复用 reports）+ 陌生人限流**，只做发送端等于给内容治理开后门 |
| B1/B2 | 短信验证 / 找回密码 | 需外部凭据。**可插拔**：默认本地实现（写日志）+ 配了凭据才走真实短信 |
| B3 | 实名认证 | 最重。必须先答九问：密钥在哪 / 谁看明文 / 脱敏到哪 / 留存多久 / 审计 / 删除 / 告知同意 |
| B4 | 图形验证码 | **拆出来提前做**：零依赖可自实现（服务端生成 SVG + session），不需要外部凭据 |
| E1 | 桌面端窗口行为 | ✅ 已修（`97a0362`），仅剩菜单栏汉化与最小化细节 |
| F1/F2 | 汉化 / 语言切换 | 前端文案**全部硬编码中文**，无 i18n 层。**Electron 菜单栏汉化可单独先做**（5 分钟，立刻可见） |
| G1 | 参照大厂持续丰富 | 方向性，无清单 |

**重排后的顺序**（架构风险 > 功能缺失 > 体验优化 > 合规重活）：
`0 菜单栏汉化 → 1 存储+多尺寸+GC → 2 下载+门槛 → 3 私信/@(+治理) → 4 i18n 全量 →
5 图形验证码 → 6 短信+找回密码 → 7 实名认证`

**零依赖下对象存储的正确做法**：**预签名 URL + 客户端直传**。
SigV4 用 Node 内置 `crypto` 手写（~60 行），**不装任何 SDK**；图片字节根本不经过应用服务器，
带宽与磁盘压力同时消失 —— 这才是 D1 真正要的。

**干系人关系的判断**：游伟说「我对摄影不是很了解」「能正常跑就没啥大问题」——
他是**雷达不是路线图**，7 个批次应进待排期队列由游威拍板；但他期待"开箱即用的成熟体验"
（"参考大厂软件"），所以**看得见的完成度**对干系人感知更强。

---

## 5. 不可破坏的不变量

### 5.0 干系人需求相关的既有事实（2026-11-19 实测）

- 图片**不在 SQLite 里**：`base64 JSON 请求体 → 解码 → 写磁盘`（`server.js` 的 `saveUpload`）。
  磁盘占用 = 1 份原图 + 1 份缩略图。**但**请求体膨胀 33%，且孤儿文件从不回收。
- 当前**没有任何** `notifications` / `follows` / `curations` / `briefs` / `devices` / `risk_flags` 表。
- 「分享」只是复制链接，**无下载、无附件响应**（`public/js/app.js` 的 `share` 动作）。
- 前端**无 i18n 层**，全部文案硬编码中文。
- **无支付、无短信、无实名、无对象存储**。

### 5.1 积分账本

- **正确的不变量是两条**（ledger 已更正过，务必按这个来）：
  1. **无孤儿扣分** —— 不存在没有对应发放的冲正行
  2. **作者删除的作品，其发放与冲正成对**
- ⚠️ **「`SUM(delta) WHERE ref_type='best_advice'` = 0」不是不变量**。
  管理员下架按产品政策**有意**留下未配对的发放（建议者没过错，不该为作品被下架买单）。
  把它当不变量会在管理员下架路径误报。
- `awardPoints` 必须包 `transaction()`（`lib/db.js` 的可重入版本），余额用**原子相对更新**。
  绝对赋值 `points = after` 是丢失更新回归（Task 2 评审发现）。
- 余额触底截断到 0 时要**补写一条同额负向流水**，保证 `SUM(delta) === SUM(balance)` 恒成立。

### 5.2 软删除 / 下架原语

`works.takeDown(id)` 是**作者删除与管理员下架共用的唯一原语**，两条路径只差「是否冲正积分」：

| | 评论软删 | `deleted_at` | 采纳标记作废 | 建议者的 30 分 |
| --- | --- | --- | --- | --- |
| 作者删除 | ✅ | ✅（只首次写） | ✅ | **退**（仅当账上确有配对发放） |
| 管理员下架 | ✅ | ✅ | ✅ | **不退**（建议者无过错） |

- 冲正前必须校验存在 `ref_type='best_advice' AND ref_id=<commentId> AND delta>0` 的发放流水；
  找不到 → **不扣分**，但仍清采纳标记；若标记指向的评论行已缺失 → **保留标记**并写
  `moderation_logs(action='adopt-anomaly')` 留痕 —— **绝不静默吞掉那笔积分**。
- `deleted_at` 用 `CASE WHEN deleted_at = 0 THEN ? ELSE deleted_at END`，重复下架幂等。
- `comment_count` 重算**必须带 `status='published'` 过滤**。
- **删除时不删文件** —— 对决卡片还要显示配图。彻底清理是管理员后台动作。
- `liveWork()` 守卫（like/bookmark/comments/best-advice 四个入口）**必须保留**：
  软删后行还在，无守卫时副号可对已删作品反复被采纳无限套现（v1 物理删除时该路径 404）。

### 5.3 擂台

- **ELO 零和**：`deltaB = -deltaA`，K 值 40/32/24 按场次递减。单边加/减分会让天梯通胀。
- **结算幂等**：`finishBattle()` 只在 `status='voting'` 时执行。`settleDueBattles()` 会被服务启动、
  每分钟定时、读接口前反复调用，**必须幂等**。
- **盲投**：`revealed = 有我的票 || 已结束 || 我是参赛方`。
  任何在 `voting` 阶段向非参与者暴露作者信息的改动，都会让玩法失效。
- **积分发放点**（`POINT_RULES` 唯一来源）：发布作品 +5 / 发布练习 +10 / 给建议 +3（仅练习作品且非作者本人）
  / 建议被采纳 +30（每作品仅一条）/ 擂台 胜 +100 · 平 +50 · 负 +20 / 兑换为负数 / 取消兑换自动退回。

### 5.4 敏感词

- 三级处置：**拦截**（拒绝发布）/ **打码**（`*` 后放行）/ **送审**（放行进人工队列）。
- **打码必须回写原文**：`moderation.filter()` 在归一化后的 `scan` 上算区间，替换要作用于原始 `text`，
  否则 `ISO 3200` 会变成 `ISO 32oo`（历史 bug，已有测试）。
- 拦截提示只回显**分类**，不回显命中的具体词 —— 防止被用来探测词库。
- 词库改完立即 `reloadLexicon()` 生效，不用重启。

### 5.5 前端

- 交互一律 `data-action` + 事件委托，处理函数在 `app.js` 的 `actions` 表与 `arena.js` 的 `arenaActions`（`Object.assign` 合并）。
- `arena.js` 不直接依赖 `app.js` 的状态 → 通过 `configureArena({refresh, getUser, login})` 注入。
- 视图之间**不互相 import**（Task 9 拆分时要守）。
- 图片懒加载：`data-fade` + `hydrateImages(root)`，否则图片一直透明。
- hash 解析用 `decodeSeg()`（捕获 `URIError` 后**按字面量返回该段**，不是返回空串——空串会错误路由到首页）。

### 5.6 `node:sqlite` 绑定

只接受 string / number / bigint / null / Uint8Array。布尔要转 `0/1`；
传对象会报 `Provided value cannot be bound to SQLite parameter N`
（曾因把 `ctx.user` 对象传给 `events.byId` 触发）。所有 `viewerId` 入参在 `shape*` 里做了 `Number()` 兜底。

---

## 6. 陷阱清单

### 6.1 会让服务莫名其妙死掉

| 坑 | 正确做法 |
| --- | --- |
| `run_in_background` 起服务（1 小时硬时限，夜间必被杀） | `node scripts/ensure-server.mjs`（detached 进程组 + 幂等自检） |
| `Start-Process` 起服务（**2026-11-19 实测：约 70 分钟后被静默杀掉**，err.log 为空、无崩溃栈） | 同上；跑测试前先跑一次 `ensure-server.mjs` |
| 服务由子代理起（任务结束服务一并被杀） | 服务永远由主控起，子代理不得 kill/重启 |
| 两个子代理同时跑接口测试（都 `reseed()` 同一 DB） | 同一时间只跑一个接口套件 |

### 6.2 会让构建失败

| 坑 | 解法 |
| --- | --- |
| `sdkmanager.bat` 喂许可 | 直接写 `<sdk>/licenses/*.hash` 文件 |
| Gradle wrapper 找不到发行版 | 预置 zip 到 `~/.gradle/wrapper/dists/<name>/<base36(MD5(url))>/` |
| electron-builder 单文件映射被**静默丢弃**（它对单文件根做 readdir） | 用**目录根 + 白名单 filter** |
| 子进程 spawn ENOENT（`cwd` 指向 asar 内路径） | `cwd` 必须是真实磁盘路径 |
| asar 里跑 ESM | 在 asar 里放一个 `server/package.json` = `{"type":"module"}` |
| `Move-Item` / `Remove-Item` / `Expand-Archive` 被安全策略拦 | `.NET [System.IO.Directory]::Move` / `[System.IO.Compression.ZipFile]::ExtractToDirectory` |
| `.ps1` 脚本 | 一律内联命令 |
| 目录被 IDE 占用（`app.asar` EBUSY，Restart Manager 查到是 **MiniMax Code 自己**持有句柄） | 换个输出目录重建，或 gitignore |

### 6.3 会让验证得出错误结论

| 坑 | 解法 |
| --- | --- |
| `Invoke-WebRequest` 测畸形 URL（它用 `System.Uri` 规范化，裸 `%` 被编成 `%25` → **假阴性 404**） | 用 Node 的 `fetch` 或 `curl.exe` |
| `node:sqlite` 返回 null-prototype 对象 → `assert.deepEqual` 对普通对象字面量会失败 | 逐字段比较 |
| 断言用相对基线 → 账本每轮漂移也全绿 | 断言绝对值或按对象配对核对 |

### 6.4 概念性陷阱

- **「目录穿越被拦截」那条断言名不副实** —— 请求在到达 `serveStatic` 前就被 WHATWG URL 解析器归一化，
  实际命中的是 404 兜底而非 403 守卫。守卫本身完好，但那条断言证明不了什么。
- `server.js` 读的是 `PORT` / `HOST`，**不是** `GUANGYU_PORT` / `GUANGYU_HOST`。
- 迁移的"跳过"判断在事务内 → 已应用版本也要 `BEGIN IMMEDIATE` 抢写锁。
  Task 12 用**双重检查**修好了（快路径无锁读 `currentVersion` 直接跳过；慢路径进事务拿锁后复检）。

---

## 7. 待裁决的遗留（deferred，不阻塞）

ledger 累计约 20 条 Minor，终审要过一遍。优先看这几条：

| 问题 | 归属 |
| --- | --- |
| 管理员下架路径丢弃 `adopt-anomaly` 痕迹（该留痕的场景没留） | P2 |
| 「管理员下架不退分」无自动化覆盖（只有单元 + 手工脚本） | P2 |
| 孤儿上传文件累积（`w-<ts>-<rand>` 从不回收；改软删除后文件不再随删清理，**累积更快**） | P2 |
| `remote → published` 恢复语义未定义 | P2 |
| `adopt-anomaly` 是新 `moderation_logs.action` 取值，后台 UI 可能显示为原始字符串 | P2 |
| 「目录穿越被拦截」断言名不副实 | 终审 |
| seed 造出「幽灵发放」（标记了已采纳但没写 +30 流水） | 终审 |

---

## 8. 工作方式

### 8.1 SDD 流程（之前用的，值得保留）

superpowers 的 **subagent-driven-development**：每个 Task 派一个独立子代理实现 →
派一个审查子代理（**产物级验证**）→ 有问题进修复轮 → 最多 5 轮。

**这套流程的价值在于它抓到的问题**：审查代理不读报告就下结论、跑变异测试验证护栏是否有牙齿、
从二进制产物里挖出源码里看不到的东西（asar 布局、卸载器里的 UTF-16 路径串、ICO 表头）。
**本项目里每一个 Important 都是审查代理发现的**，包括主控自己写 brief 时埋的两个坑。

继续用这套流程时：**新 Task 标题必须是 `### Task N: 名称`**（`task-brief` 的 awk 正则只认这个格式），
计划文档里不要出现「照搬」「类似 Task N」这类占位描述。

### 8.2 给子代理派活时必须写进指令

1. 服务已由主控托管在 4199，**不得 kill / 重启**；若改动影响启动行为，报告给主控重启。
2. 不要并发跑接口测试套件。
3. 改完跑 `test-api.mjs` + `test-unit.mjs`，报告**真实输出**。
   若报告里引用了某个不存在的文件/脚本，**先实际执行一次确认**——
   前任实现者就因为用 `-ErrorAction SilentlyContinue` 吞错误把空输出当"不存在"，
   跳过了一份明文要求执行的验证脚本（后被审查员抓出）。
4. **不要夸大**：如实标注"当前无前向引用，属潜在未触发项"，而不是夸大成"修复了正在发生的 bug"。
5. 报告失实要**保留原文 + 追加更正说明**（留审计痕迹），不要直接改掉。

### 8.3 文案调性

深色底 + 琥珀色（`--amber: #e0a75e`）+ 衬线标题。文案克制、具体、不说教：

- ✅ "拍糊了、构图塌了、后期翻车了，都可以放这里。只问问题，不评判人。"
- ❌ "欢迎来到光屿！快来分享你的精彩瞬间吧！"

**练习场不能写成"打分/排名"，擂台不能写成"投票抽奖"** —— 这是两个差异化钩子，改文案时别破坏。

---

## 9. 一句话总结现状

> **v1 的三个缺陷已全部封死并有回归护栏；桌面端与手机端安装包已产出；底层地基
> （迁移系统、可重入事务、配平积分账本、可重复测试）已就位。剩下的是「加新玩法」和「重构加固」，
> 风险比前面低得多 —— 前面那段是修别人写的代码，现在是往自己设计好的地基上加东西。**
