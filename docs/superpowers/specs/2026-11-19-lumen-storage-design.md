# 光屿 Lumen · 存储抽象与多尺寸上传 设计规格

> **日期**：2026-11-19 · **基线**：`feat/lumen-v2` @ `d3fa428`
> **来源**：游伟建议 D1「服务器存储空间需求比较大，原始摄影照片空间占用大」+
> `docs/需求评审-游伟建议的7个批次.md` 优先级 #1（与 v2 计划 Task 7 合并）
> **性质**：架构级改造，也是「下载」功能（批次 2）的前置

---

## 一、要解决的四件事

游伟说的「服务器存储撑不住」，拆开是四个具体问题：

| # | 现状 | 后果 | 本次对策 |
| --- | --- | --- | --- |
| 1 | 图片以 base64 塞进 JSON 请求体 | 请求体膨胀约 33%，6MB 图实际发 8MB；服务器带宽被图片吃满 | **票据 + 直传**：图片字节不再经过 JSON |
| 2 | 只有 1800px 大图 + 760px 缩略图 | 列表页也要下大图；详情页下 1800px 浪费流量 | **三档尺寸**：1800 / 1080 / 480，`srcset` 按需选 |
| 3 | 上传文件从不清理 | 磁盘只增不减；改软删除后累积更快 | **GC 巡检**：只删「无人引用」的孤儿文件 |
| 4 | 图片字节必须经过应用服务器 | 换个存储也只是换个盘，服务器带宽压力不变 | **对象存储可插拔**：配了凭据就浏览器直传，图片完全不经过服务器 |

> 关键认知：**零依赖下服务端无法缩放图片**（Node 内置没有图像处理能力），
> 所以多尺寸只能由**客户端 Canvas 生成**——这反而是好事：图片在上传前就已经变小。

---

## 二、存储抽象（`lib/storage.js`）

### 2.1 契约

业务代码只依赖四个方法：

```js
save(key, buf)         → Promise<{ url, bytes }>   写入并返回可访问 URL
remove(url)             → Promise<void>            按 URL 删除（不存在则忽略）
url(key)                → string                   由 key 反推 URL
directPut(key, opts)    → target | null            能让浏览器直传时返回上传目标
cspOrigins()            → string[]                 需要放进 CSP 的额外来源
usage()                 → { kind, bytes, files, names }  占用统计
```

### 2.2 两种实现

| 实现 | 何时启用 | 说明 |
| --- | --- | --- |
| `LocalStorage` | **默认** | 写 `data/uploads/`，URL 一律 `/uploads/<basename>` |
| `S3Storage` | 配齐 S3 兼容凭据 | 覆盖阿里云 OSS（S3 兼容模式）/ 腾讯云 COS / AWS S3 / MinIO |

**配置（缺任何一项都回退本地，保证零依赖开箱即跑）**

```
GUANGYU_STORAGE=s3
GUANGYU_S3_ENDPOINT=https://s3.amazonaws.com
GUANGYU_S3_BUCKET=examplebucket
GUANGYU_S3_REGION=us-east-1
GUANGYU_S3_KEY=AKIA...
GUANGYU_S3_SECRET=...
GUANGYU_S3_PUBLIC_BASE=https://cdn.example.com   # 可选：对外访问域名
GUANGYU_S3_PREFIX=lumen                          # 可选：桶内前缀
GUANGYU_S3_STYLE=virtual|path                    # 可选：寻址风格
```

**寻址风格**

| 风格 | URL 形态 | 适用 |
| --- | --- | --- |
| `virtual`（默认） | `https://<bucket>.<host>/<key>` | AWS S3、阿里云 OSS、腾讯云 COS |
| `path` | `https://<host>/<bucket>/<key>` | MinIO 自建、endpoint 是 IP（域名型 bucket 需要泛解析 DNS） |

endpoint 是 IP 时自动切 `path`。

### 2.3 SigV4 手写（零依赖）

用 Node 内置 `crypto` 手写 AWS Signature V4 的 **query 形式预签名**，约 60 行，不装任何 SDK：

```
canonicalRequest = METHOD \n canonicalUri \n canonicalQuery \n canonicalHeaders \n signedHeaders \n UNSIGNED-PAYLOAD
stringToSign     = AWS4-HMAC-SHA256 \n amzDate \n scope \n sha256hex(canonicalRequest)
signingKey       = HMAC(HMAC(HMAC(HMAC("AWS4"+secret, date), region), "s3"), "aws4_request")
signature        = hex(HMAC(signingKey, stringToSign))
```

**验证方式**：用 AWS 官方文档「Example: GET Object」的测试向量
（`AKIAIOSFODNN7EXAMPLE` / `examplebucket` / `20130524T000000Z`）校验，
期望签名 `aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404`。
这是**外部基准**，不是自己验自己。

---

## 三、上传链路：票据 + 直传

### 3.1 三步

```
① POST /api/uploads/tickets   { kind, slots:[{slot,bytes,contentType}] }
      → { ticketId, targets:[{slot,url,method,headers}] }
② 逐个 slot 直传：
      本地模式 → POST /api/uploads/put/<ticketId>/<slot>   （原始二进制）
      S3 模式  → PUT  <预签名 URL>                          （浏览器直传对象存储）
                 POST /api/uploads/confirm/<ticketId>/<slot>（服务端 HEAD 核实对象与大小）
③ POST /api/works   { …, uploadId: ticketId }
      → 服务端只登记「引用」，不再碰图片字节
```

### 3.2 票据

| 字段 | 说明 |
| --- | --- |
| `id` | 16 字节随机 hex |
| `user_id` | 绑定申请人，**他人不可用** |
| `slots` | JSON：每档的 key / 大小上限 / 声明格式 / 是否已上传 / 落盘 URL |
| `state` | `pending` → `consumed`（作品建成）/ `expired`（超时） |
| `expires_at` | 默认 30 分钟 |

票据**落库**而不是放内存：服务重启不丢，也能追溯谁在什么时候申请过上传。

### 3.3 直传与确认校验

本地直传端点校验：
1. 票据存在、**归属本人**（否则 403）、状态 `pending`（否则 409）、未过期（否则 410）
2. slot 合法且未重复上传（否则 409）
3. 大小不超过该档上限（full 6MB / md 3MB / thumb 1MB，否则 413）
4. **嗅探图片头**（JPEG/PNG/WebP）且与声明格式一致（否则 400）

S3 确认端点要求登录并校验票据所有者、状态、有效期及 slot 未确认。请求体不接受 URL 或大小；服务端对票据内的 key 发预签名 `HEAD`，确认对象存在，并验证 S3 返回的实际大小等于申请票据时声明的大小且不超过该 slot 上限。确认写入前会在事务中重新读取票据，避免并发重复确认。视频原片与封面使用相同确认流程。

### 3.4 向后兼容

`POST /api/works` 同时接受两种输入：

- `uploadId` —— 新链路（当前前端走这条）
- `image` + `thumb`（base64）—— 旧链路保留，既有调用方与测试不受影响

旧链路的落盘也改走 `storage.save()`，所以换存储实现时两条路都跟着换。

---

## 四、多尺寸

### 4.1 尺寸档位

| 档位 | 像素 | 存储列 | 用途 |
| --- | --- | --- | --- |
| 大图 | 长边 ≤ 1800 | `works.file` | 详情页 / 下载 |
| 中图 | 长边 ≤ 1080 | `works.file_md`（**新增**） | 详情页首选 |
| 缩略图 | 长边 ≤ 480 | `works.thumb` | 瀑布流卡片 |

小图不放大（`scale = min(1, max/长边)`）。

### 4.2 前端

```html
<!-- 瀑布流 -->
<img src="thumb" srcset="thumb 480w, file_md 1080w" sizes="(max-width:420px) 100vw, (max-width:720px) 50vw, 33vw">

<!-- 详情页 -->
<img src="file_md || file" srcset="file_md 1080w, file 1800w" sizes="(max-width:960px) 100vw, 60vw">
```

**老作品没有 `file_md`** → srcset 自动只剩旧的两档，行为与现在一致，不需要回填。

---

## 五、孤儿文件 GC（`lib/gc.js`）

### 5.1 引用集合

```
works.file  +  works.file_md  +  works.thumb   ← 查的是**全部作品，不筛 status**
events.cover +  rewards.image
```

> **软删除的作品仍算被引用** —— 已结算的对决记录还指着它的配图，
> 删了文件对决详情就变成空白格。

### 5.2 三条安全约束

1. 只删**没有任何引用**的文件
2. 只删创建超过 **1 小时**的文件（避免删掉「已直传、还没提交作品」的中间态）
3. 默认只扫本地磁盘；对象存储由后端自己管生命周期

### 5.3 触发时机

| 时机 | 说明 |
| --- | --- |
| 启动后 30 秒 | 首次巡检 |
| 每 6 小时 | 定时巡检 |
| 后台手动 | 「管理后台 → 存储 → 立即回收」 |

`GUANGYU_GC=off` 可关闭自动巡检（后台手动仍可用）。

### 5.4 后台可见性

新增「管理后台 → 存储」页：存储方式、占用空间、文件总数、被引用数、孤儿数、待用票据数，
并列出孤儿文件名 + 一键回收。

---

## 六、CSP 必须一起改

原来的 CSP 是 `img-src 'self' data: blob:`、`connect-src 'self'`。
接上对象存储后，**图片域名和直传域名都会被浏览器挡掉**。
所以 CSP 改为动态拼接：

```
img-src 'self' data: blob: <对象存储来源>
connect-src 'self' <对象存储来源>
```

本地存储时 `cspOrigins()` 返回空数组，CSP 与原来完全一致。

---

## 七、迁移 v5

```sql
-- works 补中图列
ALTER TABLE works ADD COLUMN file_md TEXT NOT NULL DEFAULT '';

-- 上传票据
CREATE TABLE upload_tickets (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL DEFAULT 'work',
  slots      TEXT NOT NULL DEFAULT '[]',
  state      TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
```

**版本号纪律**：v1 baseline / v2 point-ledger / v3 best-advice-ledger / v4 work-soft-delete 已发布，
本次认领 **v5**，永不修改已发布版本的 `up()`。

---

## 八、明确不做

- 不做 CDN（`GUANGYU_S3_PUBLIC_BASE` 可以指向 CDN 域名，但不是本项的工作）
- 不做图片内容审核（AI 鉴黄等）
- 不做分片上传 / 断点续传
- 不做服务端缩放（零依赖做不到）
- **不改**活动封面、奖品图的上传链路（仍是 base64），只让它们的落盘走存储抽象
- 不做对象存储的生命周期策略（由桶自身配置）

---

## 九、验收

| 检查 | 结果 |
| --- | --- |
| 接口断言 | **158 通过 / 0 失败**（原 138 + 新增 20） |
| 单元用例 | **37 通过 / 0 失败**（原 30 + 新增 7） |
| SigV4 | 与 **AWS 官方测试向量**一致 |
| 浏览器端发布实测 | **15 通过 / 0 失败**（真实 Edge 跑完整条链） |
| 截图巡检 | 22 页 × 深浅两主题，零前端错误 |

新增断言覆盖：票据申请（游客 401 / 非法档位 400）、三档直传、S3 HEAD 确认（对象不存在、大小不符、越权、过期、重复与并发确认）、
票据复用 409、非图片内容 400、三张图都可访问、作品三列齐全、中图与大图不同文件。
