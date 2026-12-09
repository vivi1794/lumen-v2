# 光屿 Lumen · 实名认证设计规格

> **日期**：2026-11-19 · **基线**：`4d2ae7c`
> **来源**：游伟建议 B3「增加实名认证」
> **对应**：`docs/需求评审-游伟建议的7个批次.md` 优先级 #7（评审称「最重」）

---

## 一、为什么这项最重

其余功能加的是**能力**，实名加的是**责任**：

| 维度 | 别的功能 | 实名认证 |
| --- | --- | --- |
| 数据 | 作品、评论 | 姓名 + 身份证号（**法定身份证件号**） |
| 存法 | 明文存 | **必须加密**，且密钥不能进库 |
| 谁能看 | 公开 | 管理员默认也只能看**脱敏值** |
| 看完 | —— | 要**二次授权** + 留审计日志 |
| 存多久 | 永久 | 有留存期限（驳回 30 天后整条删） |
| 出事 | 删了事 | 可能是法律责任 |

所以这一项的设计原则只有一条：**默认关闭，宁可没有，不要有漏洞。**

---

## 二、密钥：没配就整个功能关闭

```bash
GUANGYU_PII_KEY=<任意长随机字符串>
```

- **没配置 → 整个实名功能不可用**（接口返回 400「本服务未启用实名认证」，页面不显示实名入口）
- 绝不提供默认密钥 —— 默认密钥等于没加密
- 密钥派生：`SHA-256("lumen-pii:" + 密钥串)` → 32 字节 AES 密钥（用户不必自己凑长度）
- **换密钥 = 旧数据作废**（解不开，用户要重新提交）

**没有明文降级路径。** 这不是「先上后补」，是这个功能要么正确要么不存在。

---

## 三、数据模型（迁移 v10）

```sql
ALTER TABLE users ADD COLUMN verified_at INTEGER NOT NULL DEFAULT 0;

CREATE TABLE verifications (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  real_name_enc  TEXT NOT NULL DEFAULT '',   -- AES-256-GCM：iv:tag:ciphertext（base64url）
  id_card_enc    TEXT NOT NULL DEFAULT '',
  real_name_mask TEXT NOT NULL DEFAULT '',   -- 王*
  id_card_mask   TEXT NOT NULL DEFAULT '',   -- 110***********1234
  id_card_hash   TEXT NOT NULL DEFAULT '',   -- HMAC(pepper, 身份证号)：保证同一身份证只绑一个账号
  status         TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
  reason         TEXT NOT NULL DEFAULT '',
  reviewed_by    INTEGER NOT NULL DEFAULT 0,
  reviewed_at    INTEGER NOT NULL DEFAULT 0,
  delete_after   INTEGER NOT NULL DEFAULT 0,   -- 驳回后 30 天清理时间
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE pii_audit (            -- 谁在什么时候看了原文、做了什么审核动作
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id       INTEGER NOT NULL,
  target_user_id INTEGER NOT NULL,
  action         TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);

-- 同一个身份证号不能绑两个账号（部分唯一索引，空串不参与）
CREATE UNIQUE INDEX idx_verifications_idcard
  ON verifications (id_card_hash) WHERE id_card_hash <> '';
```

### 脱敏

| 字段 | 规则 | 例 |
| --- | --- | --- |
| 姓名 | 保留姓，其余打码 | `王*` |
| 身份证号 | 保留前 3 后 4 | `110***********1234` |

**身份证号校验**用 ISO 7064 MOD 11-2（真实校验码算法），不是长度判断。

---

## 四、生命周期：原文不长久留

```
提交 → pending（原文加密存着）
  ├─ 管理员通过 → 原文**立即清除**，只留脱敏值 + 审核时间 → users.verified_at 置位
  └─ 管理员驳回 → 原文**立即清除**，记 delete_after = now + 30 天
                    → 30 天后整条记录删除（后台巡检顺手清）
```

- 用户也可以**自己删**（`POST /api/me/verification/delete`），删完实名标记一并取消
- **驳回也不留原文**：驳回理由（"照片与证件不符"）够用户重提，不需要再存一次证件号

---

## 五、接口

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/me/verification` | 登录 | 我当前的认证状态（只回脱敏值） |
| POST | `/api/me/verification` | 登录 | 提交姓名 + 身份证号 |
| POST | `/api/me/verification/delete` | 登录 | 删除我的实名信息 |
| GET | `/api/admin/verifications` | 管理员 | 审核列表（**只有脱敏值**） |
| POST | `/api/admin/verifications/:id/approve` | 管理员 | 通过 |
| POST | `/api/admin/verifications/:id/reject` | 管理员 | 驳回（要理由） |
| POST | `/api/admin/verifications/:id/plain` | 管理员 | **看原文：需再输管理员密码 + 写审计** |
| GET | `/api/admin/pii-audit` | 管理员 | 谁看过原文 |

### 二次授权看原文

```json
POST /api/admin/verifications/15/plain
{ "password": "管理员的当前密码" }
```

- 密码错 → 403，不写审计
- 成功 → 原文在弹窗里显示一次，关闭弹窗即消失；每次查看都要重新输密码、都会写 `pii_audit`

为什么要这一层：管理员的会话可能被盗、可能点错链接。
**「能看脱敏值」和「能看原文」必须是两个不同难度的动作。**

### 提交要有独立告知同意

实名提交弹窗里有一个**单独的勾选框**（不是默认勾上的隐私政策勾选）：

> 我已阅读并同意：提交真实姓名与身份证号用于身份核验，平台按隐私政策处理这些信息。

不勾不能提交。勾选行为本身要能被追溯。

---

## 六、前端

| 位置 | 内容 |
| --- | --- |
| 资料页 | 实名区：未提交 / 待审核 / 已通过（带标记）/ 已驳回（带理由，可重新提交） |
| 提交弹窗 | 姓名 + 身份证号 + **独立告知同意勾选** |
| 删除确认 | 「删除后不可恢复，这会同时取消你的实名标记」 |
| 后台「实名认证」页 | 待审列表（脱敏值）+ 通过 / 驳回 / 查看原文 |
| 查看原文 | 要再输管理员密码；结果只在这一次的弹窗里显示 |

---

## 七、明确不做

- **不做 OCR 识别证件**（要引入图像处理依赖）
- **不做人脸核身 / 活体检测**（要外部服务 + 合规资质）
- **不做企业实名**（主体是个人摄影师）
- **不做实名作为发帖强制门槛**（自愿；强制会把人挡在门外）
- **不做身份证号上传图片**（只收文字，减少一个存储面）

---

## 八、验收

| 检查 | 结果 |
| --- | --- |
| 接口断言 | **211 通过 / 0 失败** |
| 单元用例 | **69 通过 / 0 失败** |
| 实名认证端到端实测 | **39 通过 / 0 失败** |
| 其余浏览器链路 | 发布 15/15、私信 17/17、验证码 8/8、下载 13/13、账号安全 10/10 未回归 |

### 端到端覆盖

未配密钥时功能关闭 / 提交后状态为待审核 / 列表只有脱敏值 / 管理员看原文要密码 /
密码错被拒且不写审计 / 通过后原文被清除 / 通过后有实名标记 / 驳回带理由且原文清除 /
驳回记录带 30 天清理时间 / 用户自行删除 / 同一身份证不能绑两个账号 /
身份证校验位不对被拒 / 提交时不勾告知同意不能提交 / 未登录访问接口被拒 /
非管理员访问后台接口被拒。

---

## 九、遗留

- **未做真实合规评审**：当前的告知同意文案与留存期限是工程判断，不是法律意见。
  正式运营前要找律师过一遍，并补个人信息保护影响评估。
- **未做密钥轮换**：换密钥的迁移流程没写（当前策略是「换密钥 = 旧数据作废」）。
- **未做身份证号跨库查重**：`id_card_hash` 只在本库内去重。
