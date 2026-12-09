# 光屿 Lumen · 关注 / 粉丝 / 策展合集设计规格

> **日期**：2026-11-19 · **基线**：`4d2ae7c`
> **来源**：v2 设计 §3.3「用户关系与策展」的剩余部分
> **对应**：`docs/需求提炼-游伟的建议.md` v2 设计 §3.3

---

## 一、这两件事的关系

关注是**关系**，合集是**编排**：

| | 关注 | 策展合集 |
| --- | --- | --- |
| 方向 | A → B（单向） | 无方向（合集属于作者） |
| 目的 | 「看他的更新」 | 「这些作品是一回事」 |
| 可见性 | 关注关系公开 | 公开 / 私密（私密只有作者能看） |
| 入口 | 别人的主页 | 主页「合集」标签页 + `#/curations` |

两者都只服务一件事：**让「一个人」和「一堆作品」之间有可走的路**。
作品流是时间的，合集是主题的 —— 时间之外还要有主题。

---

## 二、数据模型（迁移 v11）

```sql
CREATE TABLE follows (
  follower_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  following_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (follower_id, following_id)
);

CREATE TABLE curations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cover       TEXT NOT NULL DEFAULT '',
  visibility  TEXT NOT NULL DEFAULT 'public',   -- public | private
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE curation_works (
  curation_id INTEGER NOT NULL REFERENCES curations(id) ON DELETE CASCADE,
  work_id     INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (curation_id, work_id)
);
```

约束：

- **不能关注自己**
- **不能重复关注**（主键天然去重）
- **合集里只能放自己的作品** —— 策展是「我的编排」，不是「转载别人的」

---

## 三、接口

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/users/:id/follow` | 登录 | 关注 |
| POST | `/api/users/:id/unfollow` | 登录 | 取关 |
| GET | `/api/users/:id/follows` | 公开 | 粉丝 / 关注列表 + 计数 + 我是否关注 |
| GET | `/api/curations` | 公开 | 全部公开合集 |
| GET | `/api/users/:id/curations` | 公开 | 某人的合集（私密只对本人可见） |
| GET | `/api/curations/:id` | 公开 | 合集详情 + 里面的作品 |
| POST | `/api/curations` | 登录 | 新建 |
| PATCH | `/api/curations/:id` | 作者 | 改标题 / 说明 / 可见性 |
| DELETE | `/api/curations/:id` | 作者 | 删除合集 |
| POST | `/api/curations/:id/works` | 作者 | 加入作品 |
| DELETE | `/api/curations/:id/works/:workId` | 作者 | 移出作品 |

### `isFollowing` 这个名字

`GET /api/users/:id/follows` 的返回里：

```json
{
  "isFollowing": true,        // 我有没有关注这个人（布尔）
  "followersCount": 12,
  "followingCount": 4,
  "followers": [ ... ],
  "following": [ ... ]        // 我关注的人（数组）
}
```

> **踩过的坑**：早期版本把「我是否关注」也命名为 `following`，
> 结果**数组把布尔覆盖掉**，前端永远读不到「已关注」状态。
> 现在布尔一律叫 `isFollowing`，数组叫 `followers` / `following`。

---

## 四、封面：自动取第一件作品

合集卡片的封面不是让用户上传的（那要多一套上传 + 存储 + GC 的活），
而是**加入第一件作品时自动拿那张图的缩略图当封面**：

```js
if (added && !c.cover) curations.update(id, { cover: w.thumb || w.file });
```

代价几乎为零，收益是合集列表页有图可看 —— 否则满屏占位色。

封面文件当然也要进孤儿文件回收的**引用集合**（`lib/gc.js`）：
`works.file / works.file_md / works.thumb + events.cover + rewards.image + curations.cover`。

---

## 五、前端

| 位置 | 内容 |
| --- | --- |
| 别人的主页 | 右上角「关注 / 已关注」按钮；统计条里加「粉丝 / 关注」两项 |
| 自己的主页 | 标签页多了「合集」；可以新建合集 |
| `#/curations` | 全部公开合集的卡片网格 |
| `#/curations/:id` | 合集详情：作品网格 + 作者视角的「加入/移出作品」面板 |
| 合集卡片 | 封面（4:3）+ 标题 + 说明 + 作品数 + 私密标记 + 作者 |

视觉落在 v2 的质感层上：卡片是「一张纸」（面渐变 + 顶部内高光），
封面 4:3 裁切，悬停时卡片微抬 2px 并透出琥珀微光。

---

## 六、明确不做

- **不做互关/双向关注**（社区规模还不够，加了只是噪声）
- **不做关注动态流**（那是推荐算法的事，跟「关注」不是一回事）
- **不做合集点赞 / 合集评论**（作品本身的互动已经够用）
- **不允许合集里放别人的作品**（会变成盗图入口）
- **不做合集封面自定义上传**（自动取第一件作品已经够用）
- **不做合集排序/拖拽**（作品按加入顺序展示）

---

## 七、验收

| 检查 | 结果 |
| --- | --- |
| 接口断言 | **211 通过 / 0 失败** |
| 单元用例 | **69 通过 / 0 失败** |
| 关注/合集端到端实测 | **32 通过 / 0 失败** |
| 其余浏览器链路 | 发布 15/15、私信 17/17、验证码 8/8、下载 13/13、账号安全 10/10 未回归 |
| 截图巡检 | 深色 / 浅色 / 英文各 27 页，零前端错误 |

### 端到端覆盖

关注成功 / 重复关注幂等 / 取关 / 不能关注自己 / 粉丝与关注计数正确 /
私密合集别人看不到 / 公开合集人人可见 / 新建、编辑、删除合集 /
加入与移出作品 / 只能加自己的作品 / 删除后再取是 404 /
合集详情返回其中的作品 / `isFollowing` 布尔不被数组覆盖 /
加入第一件作品后自动有封面。
