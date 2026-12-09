# 发布到 GitHub

> 上传前请先读这一份 —— 仓库里有几个**公开的秘密**，不处理就等于把它们发出去。

---

## 一、必须先处理的三件事

### ① 演示口令是公开的

`guangyu2026` 写死在 `scripts/seed.mjs` 里。仓库一旦公开，**任何人都能用 `lin` / `guangyu2026` 登录你的实例**。

**要么**部署前清掉演示数据：

```bash
node scripts/seed.mjs --clean          # 清演示数据（保留敏感词库）
node scripts/ensure-admin.mjs --phone <你的手机号>
```

**要么**仓库设为 private。开发阶段建议先 private，代码理顺了再考虑公开。

### ② 管理员手机号

`scripts/ensure-admin.mjs` 的注释里曾经写着作者的真实手机号（已改成占位符）。
**你自己部署时不要把手机号写进任何提交过的文件** —— 它是能直接登录管理后台的凭据。

### ③ 签名密钥

`keystore.properties` 与 `*.keystore` 已在 `.gitignore` 里，**别去掉**。
release 签名口令只从环境变量读（`LUMEN_KEYSTORE_PASSWORD` 等），源码里没有。

> 签名 keystore 丢了就没法给已安装用户推更新（签名不一致会被系统拒绝覆盖安装）。
> 备份好，但别提交。

---

## 二、推上去

```bash
cd <仓库根目录>

# 1. 确认远程还没配
git remote -v

# 2. 在 GitHub 上建一个**空**仓库（不要勾 README/.gitignore/LICENSE，
#    否则两边历史对不上），然后：
git remote add origin https://github.com/<你的用户名>/<仓库名>.git

# 3. 推
git push -u origin feat/lumen-v2
```

分支说明：

| 分支 | 内容 |
| --- | --- |
| `feat/lumen-v2` | **当前的开发主线**（v2 基线 + 视频口 + AIGC 赛道 + 品牌视觉升级） |
| `master` | v1 原型基线，只作回滚点，**不要合并** |

如果想让 GitHub 默认展示 v2，可以在仓库设置里把默认分支改成 `feat/lumen-v2`。

---

## 三、仓库里有什么

```
server.js          HTTP 框架（零依赖，Node 内置模块）
lib/               领域逻辑（db / arena / points / season / gc / tiers …）
routes/            路由（20 个领域模块）
public/            前端（原生 ES Module，无构建步骤）
  css/app.css      视觉层（品牌升级在 §23 / §24）
  js/              应用代码 + views/
mobile/            Android 壳（Capacitor，纯客户端）
desktop/           Electron 桌面端
deploy/            部署件（Caddyfile / 一键部署脚本 / 隧道守护）
scripts/           种子、测试、构建、验收脚本
docs/              文档（产品方案、公网部署、群测分发、交接说明）
data/seed-img/     演示图片
```

**运行时数据不在仓库里**：`data/app.db`、`data/uploads/`、`data/backups/`、
`data/runtime/`、`data/dist/`、`data/apk/` 全部 gitignore。

---

## 四、别人 clone 下来怎么跑

```bash
git clone https://github.com/<你的用户名>/<仓库名>.git
cd <仓库名>

# 需要 Node.js ≥ 22.5（内置 node:sqlite），无需 npm install
node scripts/seed.mjs          # 灌演示数据
node server.js                  # → http://127.0.0.1:4173
```

跑测试：

```bash
node scripts/test-unit.mjs      # 单元（126）
node scripts/ensure-server.mjs --port 4199
node scripts/test-api.mjs       # 接口（302）
node scripts/test-lanes.mjs     # 视频口 + AIGC 赛道（51）
node scripts/shoot.mjs          # 截图巡检（44 页 × 深浅）
```

### 构建客户端（可选）

**桌面端**：

```bash
cd desktop && npm install && npm run dist
```

**Android**（需要 JDK 21 + Android SDK，路径走环境变量）：

```bash
export LUMEN_JDK=<JDK 21 路径>
export ANDROID_HOME=<Android SDK 路径>
node scripts/build-apk.mjs --server https://你的服务器地址
```

签名相关：

```bash
export LUMEN_KEYSTORE=<keystore 路径>
export LUMEN_KEYSTORE_PASSWORD=...
export LUMEN_KEY_ALIAS=...
node scripts/build-apk.mjs --server https://你的服务器地址
```

不设这几项也能构建，出的是**未签名包**（能装，但不是正式签名）。

---

## 五、这仓库的硬约束（改代码前必读）

1. **零依赖** —— 服务端只用 Node 内置模块，前端原生 ES Module，没有构建步骤
2. **迁移版本号只能往后加** —— 下一个可用号 **v18**（v1–v17 已发布）。
   `v1–v17` 的 `up()` **永不修改** —— `validateMigrations()` 遇到重复版本号会抛错，服务起不来
3. **积分账本不变量** —— `SUM(point_logs.delta) === SUM(users.points)` 必须恒成立
4. **类名是契约** —— 视觉改动只改 CSS 值；业务改动才动 JS
5. **i18n 中英双语** —— 新增文案两个语言都要有，`{placeholder}` 一致
6. **CSP 禁内联脚本** —— 交互走 `data-action` + 事件委托

细节见 [AGENTS.md](AGENTS.md) 与 [docs/交接说明.md](docs/交接说明.md)。

---

## 六、还没做的

- **AIGC 处罚裁定后台** —— 举报转裁定、AI 检测接真实服务、禁赛扣分、申诉通道
  （机制已在，界面还没做）
- **服务端转码与多码率** —— 视频是最��直传
- **公网运营的备案与合规** —— ICP 备案、公安备案、未成年人保护
