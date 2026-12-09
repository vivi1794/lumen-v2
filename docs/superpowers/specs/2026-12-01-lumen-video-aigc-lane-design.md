# 光屿 Lumen · 视频口 + AIGC 独立赛道 + 圆角温润视觉

> 日期：2026-12-01 · 状态：设计已拍板，进入实现
> 相关：`docs/superpowers/specs/2026-11-30-lumen-paper-d2-design.md`（D2 素纸，本轮在其上做形状调整）

---

## 1. 一句话

作品多两个维度：**是不是视频**、**是不是 AI 生成**；
AI 作品进独立赛道（自己的段位、自己的榜单），实拍只跟实拍 PK；
界面从直角回到柔和圆角。

---

## 2. 两个正交维度

| 维度 | 取值 | 作用 |
| --- | --- | --- |
| `media_type` | `photo` / `video` | 决定展示形态：静态图 or 播放器 |
| `is_ai` | `0` / `1` | 决定赛道归属与合规义务 |

赛道由 `is_ai` 推导：`real`（实拍）/ `aigc`。
所以"实拍视频"进实拍赛道，"AI 视频"进 AIGC 赛道。

---

## 3. 数据模型（迁移 v17，唯一新增版本）

```
works   + media_type TEXT DEFAULT 'photo'     照片 / 视频
        + is_ai INTEGER DEFAULT 0             是否 AI 生成
        + ai_tool TEXT DEFAULT ''             工具 / 模型名
        + ai_note TEXT DEFAULT ''             生成流程说明
        + video_url TEXT DEFAULT ''           原片地址（视频作品）
        + duration INTEGER DEFAULT 0          时长（秒）
        + video_bytes INTEGER DEFAULT 0       原片大小
battles + lane TEXT DEFAULT 'real'           对局赛道（历史稳定，不随作品改判而变）
users   + rating_ai INTEGER DEFAULT 1000      AIGC 赛道的独立 ELO
        + arena_ban_until INTEGER DEFAULT 0  禁赛到期时间戳（处罚用）
```

实拍赛道**沿用现有 `users.rating`**，既有段位、赛季、榜单逻辑一行不改。

> 迁移纪律：v1–v16 的 `up()` 永不修改；v17 是本轮唯一的 `up()`。

---

## 4. 视频链路

1. **上传**：原片直传，不转码，单文件 ≤ 100MB（mp4 / webm）。
   客户端用 `<video>` + canvas 抽第 1 秒当封面，读出时长与尺寸。
2. **票据**：沿用现有两步式（票据 → 直传 → 登记引用），新增 `video` / `poster` 两个槽位；
   对象存储走预签名 PUT，本地走 `POST /api/uploads/put`。
3. **校验**：`sniffVideo` 认格式（mp4 的 `ftyp` box / webm 的 EBML 魔数），
   声明格式与实际字节不符直接拒。
4. **Range 支持**：`serveStatic` 现在**不支持 Range**，浏览器会整段下载、视频拖不动进度条。
   必须补 `206 Partial Content` + `Accept-Ranges`。
5. **展示**：卡片 = 封面 + 时长角标 + 播放三角；详情页 = `<video controls poster preload="metadata">`。
6. **下载门槛**：原片下载同样走作者自设的积分门槛。

---

## 5. AIGC 声明

发布时「本作品由 AI 生成或辅助生成」是**必填项**，勾了必须填工具与流程说明。
作品卡与详情页显示「AI 生成」角标与工具信息，**不允许隐藏**。

---

## 6. 赛道隔离

- **对局**：发起与应战时校验两侧作品同 `lane`，跨赛道直接拒绝 —— 实拍只约实拍，AI 只约 AI。
- **段位**：实拍用 `users.rating`，AIGC 用 `users.rating_ai`；段位徽章按当前赛道取对应分数。
- **榜单**：`/api/ladder` 加 `lane` 参数，排行榜页加赛道切换，两个榜各自排。
- **积分**：AIGC 作品照常给发布积分（用户明确要求），但进的是 AIGC 赛道的独立榜单，
  AI 刷分刷不动实拍段位。
- **警示**：两条赛道页面顶部常驻说明，讲清"赛道独立、冒充会被处罚"。

### 6.1 处罚（本轮先落机制，裁定后台下一轮）

AI 作品冒充实拍参赛，审核确认后：**禁赛 30 天 + 扣 100 积分 + 记风控 + 对局作废**，
作者有一次申诉机会。

发现路径两条腿：举报（`reports`，target_type='work'）与自动检测接入位
（`lib/imagecheck.js` 旁边加 `aiDetect`，默认 off，**没配就明确返回「没审」**）。

---

## 7. 发现页四个标签

`作品`（实拍照片）｜`练习场`（现状不动）｜`视频`（全部视频）｜`AIGC`（全部 AI 作品，照片+视频）

- API 加两个**正交**参数：`?media=video` / `?ai=1`，与现有 `kind` 不冲突
- 四个标签共享同一套发布流程
- 标签是路由状态（`#/ai`），可分享、可回退

---

## 8. 视觉：从直角回到柔和圆角（保留零彩色）

保留 D2 的零彩色体系与纸纤维质感，只改形状与层次。

- 圆角：`--radius-lg 18px` / `--radius 14px` / `--radius-sm 10px`，按钮 12px
- 层次：恢复**极轻**阴影（`0 1px 2px` + `0 8px 24px -16px`），不是旧版那种浮起重阴影
- 主按钮墨色实心、次按钮描边、输入框恢复柔和描边（不再只有底线）
- 卡片：1px 细线 + 轻阴影双层
- 照片仍是全站唯一色彩来源

---

## 9. 验收

- 迁移 v17 只加不改；`PUBLISHED_MIGRATION_HASHES` 基线不动
- 单元测试：赛道匹配拒绝、段位分列、Range 响应、sniffVideo、AIGC 声明必填
- 接口测试：视频发布全链路、AIGC 声明必填、跨赛道对局拒绝、发现页四个标签过滤
- 截图巡检扩到 44 页（视频卡、视频详情、AIGC 角标、两个赛道榜单）
- 手动验证：拖动视频进度条、跨赛道挑战被拒

---

## 10. 不在本次范围

服务端转码与多码率、APK 重出（手机端是纯客户端）、公网部署（用户明确说先不走）。
