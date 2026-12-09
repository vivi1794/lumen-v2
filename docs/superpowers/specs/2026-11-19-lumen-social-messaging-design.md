# 光屿 Lumen · 私信 + @提及 + 治理 设计规格

> **日期**：2026-11-19 · **基线**：`23b2e85`
> **来源**：游伟建议 A1「私信 功能」+ A2「@ 人的功能」
> **对应**：`docs/需求评审-游伟建议的7个批次.md` 优先级 #3

---

## 一、为什么私信必须捆绑治理（不能只做发送端）

原文档把私信归为"增加互动触点"。但放到摄影社区的语境里：

> 私信是**约炮、导流、盗图、骚扰**的主战场。
> 而光屿的核心卖点之一恰恰是**治理**（三级词库、举报、审核队列、封禁）。

只做"能发私信"而不做屏蔽/举报/限流，等于给平台开了**一个绕过后台治理的后门**：
所有被内容审核拦下的导流、约炮请求，搬到私信里就完全合规了。

所以下面四项是**捆绑交付**，不是可选项：

| 必备 | 说明 |
| --- | --- |
| **拉黑** | 拉黑后对方发不出消息；**被拉黑者看不到我的会话**（拉黑者隐私优先） |
| **陌生人首条需接受** | `pending` → 对方接受后才 `accepted`；未接受前发不出去 |
| **频率限制** | 陌生人请求 10 条/小时；已建立会话 60 条/分钟 |
| **私信举报** | 进已有的 `reports` 表，走同一套后台审核队列 |

**明确不做**：位置信息、在线状态、已读回执以外的隐私数据。

---

## 二、数据模型（迁移 v7）

```sql
CREATE TABLE conversations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_a     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'accepted',   -- pending | accepted | declined
  read_a     INTEGER NOT NULL DEFAULT 0,          -- 各自读到的最后一条消息 id
  read_b     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_a, user_b)
);

CREATE TABLE messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_id    INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'published',
  created_at INTEGER NOT NULL
);

CREATE TABLE blocks (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, blocked_id)
);

CREATE TABLE notifications (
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
```

**`user_a` 恒小于 `user_b`** —— 这样一对人只会有一条会话线，`(user_a, user_b)` 唯一约束即可。

`notifications` 表结构与 v2 设计文档 §3.3 的规划一致（沿用，不另造一套）。

---

## 三、@提及

### 3.1 解析规则

```js
/@([\p{Script=Han}A-Za-z0-9_]{2,20})(?![@\p{Script=Han}A-Za-z0-9_])/gu
```

规则必须与 `lib/auth.js` 的用户名校验一致（2-20 位中文/字母/数字/下划线）。

> **末尾的负向前瞻是必需的**：没有它，@ 一个 21 位的名字会被截断成前 20 位，
> 从而**误 @ 到另一个真实存在的用户**。用户名超长时应当不解析，而不是解析成前缀。
> （这是单元测试实测发现并修掉的真 bug。）

### 3.2 通知规则

- 不 @ 自己
- 不 @ 不存在的用户
- 不 @ 被封禁的账号
- 单条文本最多解析 10 个提及
- 去重、保持出现顺序

### 3.3 触发点

| 场景 | 通知类型 | 跳转目标 |
| --- | --- | --- |
| 评论里 @ 某人 | `mention` | 该评论所在作品 |
| 作品说明里 @ 某人 | `mention` | 该作品 |
| 收到私信 | `message` | 会话 |
| 收到陌生人消息请求 | `message_request` | 会话 |
| 对方接受了消息请求 | `message_accepted` | 会话 |
| 对方拒绝了消息请求 | `message_declined` | 会话 |

> 原文档说"作品 @ 也算"——这一点与 `comments.parent_id`（回复关系）**是两件事**：
> `parent_id` 是树形对话，@ 提及是平铺点名，落地方式完全不同。

---

## 四、接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/messages` | 会话列表 + 收到的请求 + 未读数 |
| GET | `/api/messages/:id` | 会话详情（读取即标记已读） |
| POST | `/api/messages` | 发消息（首条自动走请求流程） |
| POST | `/api/messages/:id/accept` | 接受消息请求 |
| POST | `/api/messages/:id/decline` | 拒绝消息请求 |
| POST | `/api/messages/:id/report` | 举报私信 → `reports` 表 |
| POST | `/api/users/:id/block` | 拉黑 |
| POST | `/api/users/:id/unblock` | 解除拉黑 |
| GET | `/api/blocks` | 我的黑名单 |
| GET | `/api/notifications` | 通知列表 + 未读数 |
| POST | `/api/notifications/read` | 标记已读（传 ids 或全标） |
| GET | `/api/unread` | 顶栏角标用：两个未读数一次拿 |

### 发消息的校验顺序

1. 目标存在且可接收私信
2. 不是自己
3. 内容非空
4. **对方拉黑了我** → 403「对方已拒收你的消息」
5. **我拉黑了对方** → 403「你已拉黑对方，解除后才能发消息」
6. 频率限制（陌生人请求 10/小时，已建立会话 60/分钟）
7. 被拒绝过要等 30 分钟才能再发起（防骚扰但留出路）
8. 内容过敏感词过滤

---

## 五、前端

### 5.1 顶栏

私信与通知两个入口，登录后才显示，各自带未读角标（>99 显示 `99+`）。

### 5.2 私信页（`#/messages`）

左右两栏：左侧会话列表（+ 收到的请求），右侧会话内容。

- **收到的消息请求**：琥珀色高亮块，带「接受 / 拒绝」两个按钮
- **会话项**：头像、昵称、未读数、最后一条消息摘要、时间
- **会话主区**：消息气泡（自己的靠右、琥珀淡底）、输入框、顶部有「拉黑 / 举报」
- 未接受时输入框位置显示"对方还没接受你的消息"

### 5.3 @ 选择器

在**评论框**和**发布页的作品说明**里，输入 `@` 弹出候选列表：

- 上下键选择、Enter/Tab 确认、Esc 关闭
- 选中后自动补全 `@用户名 ` 并把光标放到后面
- 候选来自 `/api/users?q=`（该接口已补上 `username` 字段）

### 5.4 通知页（`#/notifications`）

列表项：图标 + 摘要 + 时间，未读的高亮；顶部有「全部标为已读」。

---

## 六、明确不做

- 不做**关注 / 粉丝**（v2 设计文档 §3.3 的另一条，本项只做私信与 @）
- 不做**策展合集**
- 不做在线状态、位置信息
- 不做已读回执以外的任何隐私数据
- 不做服务端推送（Web Push / VAPID）

---

## 七、验收

| 检查 | 结果 |
| --- | --- |
| 接口断言 | **211 通过 / 0 失败**（原 182 + 新增 29） |
| 单元用例 | **47 通过 / 0 失败**（原 41 + 新增 6） |
| 浏览器端私信与 @ 实测 | **17 通过 / 0 失败** |
| 其余浏览器链路 | 发布 15/15、下载 13/13（未回归） |
| 截图巡检 | 深浅各 24 页，零前端错误 |

### 新增断言覆盖

游客发私信被拒 / 陌生人首条进入待接受 / 对方收到消息请求与通知 /
接受前状态是 pending、接受后是 accepted / 已建立会话后可继续发 /
对方收到 `message` 通知 / 拉黑成功且黑名单有对方 / 被拉黑后发不出消息（403）/
被拉黑者看不到拉黑者的会话 / 解除拉黑后能发 / 私信举报进后台审核队列 /
带 @ 的评论产生提及通知 / 未读数大于 0 / 全部已读后未读数下降 /
@ 不存在的用户不产生通知。

### 单元用例覆盖

`parseMentions` 的中文/英文/去重/顺序/超长不截断 /
`notifyMentions` 不 @ 自己、不 @ 不存在的用户 / 拉黑方向是单向的 /
私信首条 pending、接受后 accepted、未读数正确 / 通知标记已读后未读归零。
