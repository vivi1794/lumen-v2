# 光屿 Lumen

> 一个为摄影师准备的作品社区：发作品、认真讨论、把线上关系带到线下，
> 还有两个别的社区没有的东西 —— **练习场**（烂片也有地方去）和 **擂台**（单张作品 1v1，赢积分换实物）。
> 零依赖 Node.js 原型，开箱即跑。

![发现页](data/shots/01-feed.png)

---

## 快速开始

```bash
# 需要 Node.js ≥ 22.5（内置 node:sqlite），无需 npm install
node server.js
# 打开 http://127.0.0.1:4173
```

首次体验建议先灌入演示数据（12 件作品、43 条评论、4 场活动、5 个账号）：

```bash
node scripts/seed.mjs          # 已有数据时会跳过
node scripts/seed.mjs --reset  # 清空并重建
```

| 账号 | 密码 | 角色 |
| --- | --- | --- |
| `admin` | `guangyu2026` | 普通用户（演示账号**不是**管理员） |
| `lin` / `chen` / `miya` / `zhou` | `guangyu2026` | 普通用户 |

> ⚠ **这组口令是公开的，写在源码里。**
> 把这个仓库公开到 GitHub 之后，**任何人**都能用 `lin` / `guangyu2026` 登录你的实例。
> 如果你打算公开部署，请务必先做这一步：
>
> ```bash
> # 1) 清掉演示数据（保留敏感词库 —— 它是内容安全的第一道防线）
> node scripts/seed.mjs --clean
>
> # 2) 预置你自己的管理员（登录名 = 手机号）
> node scripts/ensure-admin.mjs --phone <你的手机号>
>
> # 3) 改掉所有演示账号的口令，或直接删掉它们
> ```
>
> 生产环境请立刻修改密码，并删除演示数据。

> **接手开发？** 先读 [HANDOFF.md](HANDOFF.md)：架构地图、数据模型、关键不变量、常见坑、下一步优先级都在里面，专为"交给另一个人或另一个 AI"写的。

## 已经能用的功能

**作品**
- 拖拽上传，浏览器端自动压缩（长边 1800px）+ 生成缩略图 + 取主色占位
- **视频作品**：原片直传不转码（MP4 / WebM，单文件 ≤ 100MB），浏览器抽第 1 秒作封面，卡片带时长角标，详情页可播可拖进度条（服务端支持 Range 分段取）
- **作品卡带信息层次**：悬停浮起参数条（快门参数 + 赛道）、作者旁挂段位牌（按赛道取分）、互动三连（赞·评·下载）
- 瀑布流发现页：最新 / 热门（赞×4 + 评×6）、标签筛选、全文搜索（标题/描述/标签/作者）
- 发现页四个标签：**作品**（实拍照片）/ **练习场** / **视频** / **AIGC**；桌面端另有精选大卡与侧边筛选
- 作品详情：大图、拍摄参数（机身/镜头/光圈/快门/ISO）、标签、点赞、收藏、分享
- 删除自己的作品（文件一并清理）

**视觉**
- 两个品牌色：**墨青**管结构（主按钮、选中态、导航）、**砖橙**管动作（发布 / 挑战 / 投票 / AI 角标）
- 按钮四级分工 + 三档尺寸，**有体感**：悬停上浮、按下下沉收紧阴影、键盘焦点光环、顶部受光高光
- 深浅两套主题，照片是内容的主角 —— 界面不与照片抢色

**AIGC 独立赛道**
- 发布时「本作品由 AI 生成或辅助生成」是必填声明，勾了要写清**工具**与**生成流程**
- 「AI 生成」角标在卡片与详情页都显示，**不可隐藏**
- 赛道由声明推导：实拍进实拍赛道，AI 进 AIGC 赛道
- 擂台**跨赛道约不到**：实拍只跟实拍 PK，AI 只跟 AI PK
- 段位与榜单**各一套**：AIGC 赛道用独立的 `rating_ai`，AI 刷分刷不动实拍段位
- 视频与是否 AI 是**两个正交维度**：实拍视频进实拍赛道，AI 视频进 AIGC 赛道

**讨论**
- 评论、二级回复（带 @ 引用）、删除自己的评论
- 评论提交前经过敏感词处理，命中会返回提示

**账号**
- 注册 / 登录 / 退出，scrypt 加盐哈希，HttpOnly + SameSite=Lax 会话 Cookie，30 天有效
- 个人主页：作品 / 收藏 / 报名三个 Tab，昵称与简介编辑；显示段位、积分、擂台战绩
- 封禁、角色管理（管理员）

**练习场：烂片也有地方去**
- 发布时可选「作品」或「练习 · 求诊断」，练习作品只进练习场，不占作品流
- 练习场的排序不是点赞，而是「讨论最多」；不设踩、不显示分数
- 评论可标记为**建议**；其他用户可点「有用」
- 作者可**采纳**一条建议：置顶高亮，建议者得 **30 积分**（每个作品只能采纳一条）
- 练习场文案与引导都指向「下次怎么拍好」，而不是「好不好看」

**擂台：单张作品 1v1 排位赛**
- 从自己的任意作品「上擂台」，向社区里**任意一位摄影师**下战书；对方选一张作品应战
- **两条赛道各自为政**：实拍赛道与 AIGC 赛道，对局不能混，段位与榜单分开
- 48 小时盲投：投票前看不到作者，参赛双方不能投票，一人一票
- ELO 段位分（零和）：青铜 → 白银 → 黄金 → 铂金 → 钻石 → 大师 → 宗师
- 积分：胜 +100，平 +50，负 +20（参与也有分）
- 排行榜按段位分排序，展示战绩与积分
- 到期自动结算（服务启动 + 每分钟巡检 + 读接口前惰性结算），管理员可强制结算

**积分商城**
- 打擂、被采纳建议、发布练习作品都能攒积分
- 奖品有库存与上下架；兑换扣积分、减库存、生成待发货记录
- 后台可上架/下架/删除奖品，标记发货，取消兑换并自动退回积分

**内容安全（核心差异点）**
- 三级处置：**拦截**（拒绝发布）/ **打码**（`***` 后放行）/ **送审**（放行并进人工队列）
- 抗绕过：NFKC 归一化、零宽字符剔除、拆字插符号、常见 leet 替换（`0→o`、`@→a`）、英文词边界匹配
- 管理后台：词库增删改、启停、三级切换、**在线命中测试**、审核日志、举报处理（可一键下架）
- 用户举报：作品 / 评论 / 用户，进入后台队列

**线下活动**
- 活动列表（即将开始 / 已结束 / 我报名的）、详情页、封面、城市与场地
- 报名 / 取消报名，容量上限事务性校验，满员禁用
- 报名名单、主办方、签到码（仅主办方与管理员可见）
- 后台创建 / 编辑 / 删除活动，可上传封面、设置费用与人数上限

## 界面

| | |
| --- | --- |
| ![作品详情](data/shots/02-work-detail.png) | ![活动列表](data/shots/03-events.png) |
| ![活动详情](data/shots/04-event-detail.png) | ![发布页](data/shots/05-upload.png) |
| ![个人主页](data/shots/06-profile.png) | ![管理后台](data/shots/09-admin-overview.png) |

擂台与练习场：

| | |
| --- | --- |
| ![擂台](data/shots/13-arena.png) | ![对决详情](data/shots/14-battle.png) |
| ![排行榜](data/shots/15-ladder.png) | ![积分商城](data/shots/16-rewards.png) |
| ![练习场](data/shots/17-practice-feed.png) | ![练习作品详情](data/shots/18-practice-detail.png) |
| ![发起挑战](data/shots/21-challenge-modal.png) | ![后台商城](data/shots/20-admin-rewards.png) |

移动端（390px）：

<img src="data/shots/07-feed-mobile.png" width="300" alt="移动端发现页"> <img src="data/shots/08-events-mobile.png" width="300" alt="移动端活动页">

## 目录结构

```
guangyu/
├─ server.js              # HTTP 框架：静态资源、路由匹配、鉴权、限流、优雅退出
├─ routes/                # 路由按领域拆分，每模块导出 register(add)
│  ├─ index.js            # registerAll(add) 聚合入口
│  ├─ shared.js           # 共享层：lib 符号再导出 + 跨段 helper
│  └─ auth/works/comments/arena/briefs/admin/... 共 20 个模块
├─ lib/
│  ├─ db.js               # SQLite 表结构与数据访问（node:sqlite，无依赖）
│  ├─ arena.js            # 擂台：ELO、结算、积分、商城兑换、复赛
│  ├─ season.js           # 赛季：28 天周期、段位软重置、快照、榜单
│  ├─ brief.js            # 命题：主题挑战（按标签自动收作品 + 点赞出榜）
│  ├─ auth.js             # 密码哈希、会话签发、Cookie
│  ├─ antifraud.js        # 反作弊：设备指纹 + 聚集检测
│  ├─ moderation.js       # 敏感词引擎（归一化 + 宽松正则 + 三级处置）
│  └─ util.js             # 静态文件、JSON、限流、文本清洗
├─ public/                # 前端：原生 ES Module + 手写 CSS，无构建步骤
│  ├─ index.html
│  ├─ css/app.css
│  └─ js/{app,arena,ui,api,i18n}.js + views/{feed,work,upload,profile,briefs}.js
├─ scripts/
│  ├─ seed.mjs            # 演示数据
│  ├─ make-images.py      # 程序化生成 12 张演示「摄影作品」
│  ├─ test-unit.mjs       # 单元测试（125 项）
│  ├─ test-api.mjs        # 端到端接口测试（291 项）
│  └─ shoot.mjs           # 无头 Edge 截图巡检（同时捕获前端报错）
├─ data/                  # 运行时数据（SQLite、上传图片、截图）
└─ docs/                  # 产品方案、社区公约
```

## 敏感词引擎怎么工作

```
原始文本
  → NFKC 归一化 / 去零宽字符 / 压缩空白
  → 逐字符 leet 归一（0→o、1→i、@→a…）
  → 对每个词条编译宽松正则：字符之间允许任意分隔符
      · 中文/混合词：子串匹配（傻 逼、傻*逼 都能命中）
      · 纯英文数字词：加词边界，避免 class 命中 ass
  → 取最严重级别作为处置：block > mask > review
  → 打码时合并重叠区间，按长度替换为 *
```

词条存在数据库里，后台修改后调用 `reloadLexicon()` 立即生效，无需重启。
拦截提示只回显**分类**，不回显命中的具体词，避免被用来探测词库。

## API 速览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/register` `/login` `/logout` | 注册 / 登录 / 退出 |
| GET/PATCH | `/api/me` | 当前用户、资料修改 |
| GET | `/api/works?sort=&tag=&q=&page=` | 作品列表 |
| POST/GET/DELETE | `/api/works` `/api/works/:id` | 发布 / 详情 / 删除 |
| POST | `/api/works/:id/like` `/bookmark` | 点赞 / 收藏（切换） |
| GET/POST | `/api/works/:id/comments` | 评论列表 / 发表 |
| DELETE | `/api/comments/:id` | 删除评论 |
| GET | `/api/tags` `/api/users` `/api/users/:id` | 热门标签、摄影师检索、用户主页 |
| POST | `/api/comments/:id/helpful` | 建议「有用」开关 |
| POST | `/api/works/:id/best-advice` | 作者采纳建议（+30 积分） |
| GET | `/api/battles?scope=arena\|mine\|history` | 擂台列表 |
| POST | `/api/battles` | 发起挑战 `{opponentId, workId, message}` |
| POST | `/api/battles/:id/accept` `/decline` `/vote` | 应战 / 拒绝 / 投票 `{side:'a'\|'b'}` |
| GET | `/api/ladder` | 排行榜（段位分降序） |
| GET | `/api/rewards` / POST `/api/rewards/:id/redeem` | 积分商城 / 兑换 |
| GET | `/api/me/points` `/api/me/works` | 积分流水 / 我的作品（选参战作品） |
| GET | `/api/events?scope=upcoming\|past` | 活动列表 |
| POST | `/api/events/:id/signup` | 报名 / 取消 |
| POST | `/api/reports` | 举报 |
| GET | `/api/admin/stats` `works` `reports` `lexicon` `modlogs` `users` `events` | 后台 |
| POST/PATCH/DELETE | `/api/admin/lexicon/:id` 等 | 词库、作品状态、举报、用户、活动管理 |

统一返回 `{ ok: true, ... }`；出错返回 `{ ok: false, error: "中文提示" }`，并带合适的 HTTP 状态码。

## 测试

```bash
# 终端 1：限制关闭，便于反复登录（仅测试用）
PORT=4199 GUANGYU_DEV_LIMITS=off node server.js
# Windows PowerShell: $env:PORT=4199; $env:GUANGYU_DEV_LIMITS='off'; node server.js

# 终端 2
BASE=http://127.0.0.1:4199 npm test     # 98 项端到端断言
npm run shots                            # 截图 + 前端报错巡检（需要 Edge）
```

当前状态：**98 / 98 通过**，前端控制台无报错。

## 生产前必须处理的 8 件事

1. **改密码、删演示数据**，关闭开放注册或加邀请码。
2. **HTTPS + 反向代理**（Nginx/Caddy），设置 `GUANGYU_SECURE_COOKIE=1`。
3. **接入第三方内容审核**：自建词库挡不住谐音、拼音、图片违规，文本接易盾/阿里云内容安全/tianyu，图片接机审 + 人审。`lib/moderation.js` 已留出扩展位置。
4. **备份**：`data/app.db`（WAL 模式，需同时备份 `-wal`/`-shm` 或先 checkpoint）+ `data/uploads/`。
5. **限流上移**到网关层，进程内令牌桶只适合单机。
6. **图片存储换对象存储 + CDN**，并生成多种尺寸。
7. **合规**：ICP 备案、公安备案、隐私政策、用户协议、未成年人保护、活动安全责任（见 `docs/产品方案.md`）。
8. **日志与审计**：审核日志目前存库，生产建议同步到独立日志系统并保留 6 个月以上。

## 已知限制

- 图片格式仅 JPG/PNG/WebP；HEIC 需客户端先导出。视频仅 MP4/WebM。
- 上传走「票据 + 直传」，图片单张 6MB、视频单文件 100MB；大文件量产应改成分片直传对象存储。
- 视频原片直传不转码，没有多码率与 CDN 加速；服务端也不做二次编码。
- AIGC 的**处罚裁定后台还没做**（举报转裁定、AI 自动检测接入位、禁赛/扣分/风控/申诉界面）。当前只有举报通道与 `lib/aidetect.js` 的接入位（没配检测服务时明确返回「没审」）。
- 没有邮件/短信验证，没有找回密码，没有关注关系与消息通知（数据表已预留位置）。
- 擂台的反作弊只有基础手段（参赛者回避、一人一票、每日发起上限、登录才能投票），没有设备指纹与行为风控；正式运营需要加。
- 积分没有流水对账与人工审核；兑换没有对接支付与物流，发货靠后台人工标记。
- 段位分是零和 ELO，新人初始 1000；长期运营需要赛季重置或分段 K 值，否则会通胀/固化。
- 无 PWA/离线能力，无原生 App；前端未做 SSR，首屏依赖 JS。
- 活动支付未接入，目前只记录费用；签到码仅展示，未做扫码核销。

## 打包分发

v2 起提供可安装的桌面端与手机端：

| 平台 | 产物 | 构建方式 |
| --- | --- | --- |
| Windows | `desktop/release-2.6.0/光屿Lumen-Setup-2.6.0.exe`（约 121MB，Electron + NSIS，未签名） | `cd desktop && npm install && npm run dist` |
| Android | `mobile/android/app/build/outputs/apk/debug/app-debug.apk`（约 3.9MB） | `cd mobile && npx cap sync android && cd android && gradlew assembleDebug` |

桌面端默认**本地自带**数据（装完即用），可在应用内切换为连接远程服务器；
手机端是**纯客户端**，需在首次启动时填写服务器地址。

安装步骤、SmartScreen 提示处理、局域网共享方法、正式运营前的检查清单见 **[docs/分发说明.md](docs/分发说明.md)**。

> 打包是「在外面套壳」：应用本身**仍然零依赖**，`server.js` / `lib/` / `routes/` / `public/` 的业务代码一行未改。
> 桌面端主进程用 `ELECTRON_RUN_AS_NODE=1` 把原样的 `server.js` 跑成子进程，数据落在
> `%APPDATA%\光屿 Lumen\data`（安装目录只读，不能写）。

> ⚠️ 改了源码目录结构（新增顶层目录）**必须同步** `desktop/package.json` 的
> `build.files.filter` —— 漏掉的目录不会进包，打出来的应用启动即退。
> 加过 `routes/**/*`（Task 8 路由拆分后漏过一次）。
>
> ⚠️ electron-builder 需要下载 electron 运行时。网络不通时报超时是正常现象；
> 本机已有缓存时，把 zip 复制到 `%LOCALAPPDATA%\electron\Cache\<sha256(下载URL的dirname)>\` 即可离线构建。

