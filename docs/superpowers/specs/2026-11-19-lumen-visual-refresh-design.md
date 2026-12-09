# 光屿 Lumen · 视觉升级设计规格

> **日期**：2026-11-19 · **基线**：`feat/lumen-v2` @ `57fc7db`
> **范围**：视觉层重构（设计令牌 + 组件层级 + 交互态 + 浅色主题）
> **用户已确认的三项决策**：
> 1. 改动范围 = **只重做视觉层**（不动信息架构、不动业务模板与路由）
> 2. 色调 = **增加浅色主题可切换**（深色为默认，保留琥珀 + 衬线调性）
> 3. 验收 = **看截图对比**（22 页 × 2 主题）

---

## 一、问题陈述（审计实测）

| 缺口 | 实测 | 后果 |
| --- | --- | --- |
| 无间距刻度 | 31 个不同 px 间距值散在 186 处声明里（`7px` `9px` `11px` `22px` …） | 改一处必崩一片，页面节奏对不齐 |
| 无字号分级 | 正文 13 / 13.5 / 14 混用；标题 19 / 20 / 21 / 22 / 26 / 27 / 30 / 32 混用 | 层级靠猜，不成体系 |
| 无高度层级 | 卡片 / 弹窗 / 表格几乎都是「1px 边框 + 极淡底色」 | 深色底上看不出前后关系，页面扁平 |
| 键盘不可达 | `:focus` 全站**仅 2 处** | 键盘用户看不出焦点在哪 |
| 无动效降级 | `prefers-reduced-motion` **0 处** | 前庭障碍 / 晕动症用户无从规避 |
| 悬停粘滞 | `:hover` 23 处，无 `hover: hover` 守卫 | 移动端点完按钮，悬停态黏住不放 |
| 加载无过渡 | 只有转圈，没有占位 | 列表「突然出现」，完成度感低 |
| 缺细控件 | 滚动条、表单控件跟随浏览器默认浅色 | 破坏暗色沉浸 |

---

## 二、设计令牌体系

### 2.1 层级结构

```
原始色板（品牌常量）  →  语义令牌（主题相关）  →  组件令牌（可选）
   #e0a75e 琥珀            --accent / --accent-fill     .btn-primary
   #ece9e4 纸白            --text / --text-dim          .card-title
```

**规则**：任何组件只允许引用**语义令牌**，不允许写死颜色。唯一例外是段位色（`--tc`，由 `arena.js` 按段位注入）。

### 2.2 间距刻度（8 项，替代 31 个散值）

| 令牌 | 值 | 典型用途 |
| --- | --- | --- |
| `--sp-1` | 4px | 图标与文字、标签内间距 |
| `--sp-2` | 8px | 紧凑控件间距、chip 之间 |
| `--sp-3` | 12px | 控件内边距、meta 行间距 |
| `--sp-4` | 16px | 卡片内边距、字段间距 |
| `--sp-5` | 20px | 区块内边距 |
| `--sp-6` | 24px | 卡片之间、区块之间 |
| `--sp-8` | 32px | 页面段落 |
| `--sp-10` | 40px | 大区块 |
| `--sp-12` | 48px | 页面级留白 |
| `--sp-16` | 64px | 首屏留白 |

**映射规则**：`7→8`、`9→8 或 12`、`11→12`、`22→24`、`26→24`、`34→32`、`46→48`、`28→32`、
`13/14→12/16`、`18→16 或 20`、`15→16`、`6→4 或 8`、`5→4`、`10→8`、`42/50→40/48`、`44→48`。
尺寸类（头像直径、图标像素、圆角半径）**不进刻度**，保持原值。

### 2.3 字号刻度（10 级）

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `--fs-xs` | 11px | 微型标签（`letter-spacing` 0.1em+） |
| `--fs-sm` | 12px | 辅助信息、时间戳 |
| `--fs-md` | 13px | 小正文、meta |
| `--fs-base` | 14px | 正文基准 |
| `--fs-lg` | 16px | 小标题 |
| `--fs-xl` | 19px | 卡片标题 / 弹窗标题 |
| `--fs-2xl` | 22px | 区块标题 |
| `--fs-3xl` | 27px | 页面标题、作品标题 |
| `--fs-4xl` | 34px | 展示级数字（英雄区、统计） |

标题统一 `--serif`，字距收紧；正文 `--sans`。

### 2.4 高度层级（3 级）

| 令牌 | 深色 | 浅色 | 用途 |
| --- | --- | --- | --- |
| `--elev-1` | `0 1px 2px rgba(0,0,0,.35)` | `0 1px 2px rgba(28,24,18,.08)` | 卡片、图片框 |
| `--elev-2` | `0 8px 24px -10px rgba(0,0,0,.55)` | `0 10px 26px -12px rgba(28,24,18,.16)` | 弹窗、下拉、浮层 |
| `--elev-3` | `0 28px 64px -24px rgba(0,0,0,.7)` | `0 28px 64px -26px rgba(28,24,18,.24)` | 对决大图、聚焦卡片 |

### 2.5 动效

| 令牌 | 值 |
| --- | --- |
| `--dur-fast` | 120ms |
| `--dur` | 180ms |
| `--dur-slow` | 320ms |
| `--ease` | `cubic-bezier(.2,.7,.2,1)` |
| `--ease-out` | `cubic-bezier(.16,1,.3,1)` |

**降级**：全局 `@media (prefers-reduced-motion: reduce)` 把动画/过渡时长压到 0.01ms 并禁用滚动平滑。

---

## 三、主题令牌（深色为默认）

### 3.1 主题机制

- 默认 **深色**（保持产品既定调性，不跟随系统）
- 用户点击切换 → `<html data-theme="light">` → 写入 `localStorage['lumen-theme']`
- 支持 URL 覆盖 `?theme=light|dark`（便于截图与分享，不写库）
- 切换**不重排布局**：所有颜色差异都走 CSS 变量，切换零重排

### 3.2 语义令牌对照表

| 语义令牌 | 深色 | 浅色 | 说明 |
| --- | --- | --- | --- |
| `--bg` | `#0b0b0c` | `#f6f4f1` | 页面底 |
| `--bg-soft` | `#101012` | `#eceae6` | 分区底 |
| `--surface` | `#131315` | `#ffffff` | 卡片面 |
| `--surface-2` | `#191919` | `#f1efeb` | 控件面 / 悬停面 |
| `--surface-3` | `#202023` | `#e6e3dd` | 选中面 |
| `--overlay` | `rgba(24,24,26,.96)` | `rgba(255,255,255,.97)` | 弹层 / 吐司 |
| `--backdrop` | `rgba(5,5,6,.72)` | `rgba(38,34,28,.42)` | 遮罩 |
| `--line` | `#26262a` | `#ddd8d0` | 主边框 |
| `--line-soft` | `#1e1e21` | `#e8e4de` | 分隔线 |
| `--line-strong` | `#3a3a40` | `#c9c2b7` | 强调边框 / 虚线框 |
| `--text` | `#ece9e4` | `#211f1c` | 正文 |
| `--text-dim` | `#a8a29a` | `#55504a` | 次级 |
| `--text-mute` | `#7c766e` | `#7d766c` | 弱化 |
| `--accent` | `#e0a75e` | `#8a5a1c` | 琥珀**文字/描边** |
| `--accent-fill` | `#e0a75e` | `#e0a75e` | 琥珀**填充底**（两套一致） |
| `--accent-ink` | `#17130d` | `#2a1d0c` | 琥珀底上的文字 |
| `--accent-soft` | `rgba(224,167,94,.12)` | `rgba(168,112,42,.10)` | 琥珀淡底 |
| `--ring` | `rgba(224,167,94,.55)` | `rgba(138,90,28,.5)` | 焦点环 |
| `--danger` | `#d9604f` | `#b23c2c` | 危险 |
| `--ok` | `#6fae8a` | `#2f7a52` | 成功 |
| `--info` | `#9fc3d8` | `#2f6f96` | 信息（建议标签） |
| `--scrollbar` | `rgba(255,255,255,.16)` | `rgba(0,0,0,.22)` | 滚动条 |

### 3.3 对比度校准（必须过）

| 场景 | 比值 | 判定 |
| --- | --- | --- |
| 深色 `--accent` 文字 on `--bg` | 9.2 : 1 | ✅ AAA |
| 浅色 `--accent` 文字 on `--bg` | 5.4 : 1 | ✅ AA（正文 4.5 达标） |
| `--accent-ink` on `--accent-fill` | 7.8 : 1 | ✅ AAA |
| 浅色 `--text-mute` on `--surface` | 4.6 : 1 | ✅ AA |
| 段位色 on `--surface`（浅色） | 由 `color-mix(tc 70%, 文字色)` 压深 | ✅ 提至 ≥ 4.5 |

> **浅色下的关键决策**：`--accent` 与 `--accent-fill` 拆成两个令牌。
> 若沿用单一琥珀 `#e0a75e`，它在 `#f6f4f1` 上只有 **1.9 : 1**，做文字完全不可读。
> 所以浅色下 `--accent`（文字/描边）压深为 `#8a5a1c`，而按钮填充仍是原琥珀 —— 品牌观感不变，可读性达标。

### 3.4 浅色下必须逐项改的硬编码

| 位置 | 原值 | 改为 |
| --- | --- | --- |
| `body::before` 光晕 | 琥珀 7% + 冷灰 5% | 暖白 55% + 冷 40%（否则底色发脏） |
| `.card-media::after` 描边 | `rgba(255,255,255,.05)` | `rgba(30,26,20,.10)` |
| `.modal` 底 | `#131315` | `var(--surface)` |
| `.toast` 底 | `rgba(24,24,26,.96)` | `var(--overlay)` |
| `.topbar` 底 | `rgba(11,11,12,.82)` | `var(--topbar-bg)`（浅色 `rgba(246,244,241,.82)`） |
| `.tabbar` 底 | `rgba(13,13,14,.94)` | `var(--tabbar-bg)` |
| `.form-error` 字色 | `#e08a7d` | `var(--danger)` |
| `.badge-ok/-warn/-danger` 字色 | `#8fc9a9` / `#e0b96e` / `#e08a7d` | `var(--ok)` / `var(--accent)` / `var(--danger)` |
| `.advice-tag` | `#9fc3d8` | `var(--info)` |
| 段位 `.tier` | `--tc` 原色 | 浅色下 `color-mix(in srgb, var(--tc) 70%, #1a1714)` |

---

## 四、组件配方

### 4.1 卡片（统一三处：作品卡 / 对决卡 / 奖品卡 / 统计卡）

```
底：var(--surface)     边：1px solid var(--line)     圆角：var(--radius)     影：var(--elev-1)
悬停：边 → var(--line-strong)，影 → var(--elev-2)
```

### 4.2 图片框（`.card-media` / `.work-img` / `.duel-imgwrap`）

```
背景：var(--surface-2)   圆角：var(--radius)   边：1px solid var(--line-soft)   影：var(--elev-1)
加载：底色先铺 surface-2，避免白闪；图片 opacity 0→1 淡入 400ms
悬停：scale(1.028)，仅在 @media (hover:hover) 下生效
```

### 4.3 按钮

| 变体 | 底 | 字 | 边 | 悬停 |
| --- | --- | --- | --- | --- |
| `btn-primary` | `--accent-fill` | `--accent-ink` | 透明 | 提亮 4%，`--elev-1` |
| `btn-ghost` | 透明 | `--text-dim` | `--line` | 底 `--surface-2`，字 `--text` |
| `btn-quiet` | 透明 | `--text-dim` | 透明 | 字 `--text` |
| `btn-danger` | 透明 | `var(--danger)` | `danger 40%` | 底 `danger 12%` |

统一：高度 34px（小号 28px）、圆角 999px、`--dur-fast` 过渡、按压缩放 1px。

### 4.4 表单

- 输入框：`--surface-2` 底 + `--line` 边；聚焦时边 → `--accent`、底 → `--surface-3`、外发光 `--ring`
- 标签：`--fs-xs` + `letter-spacing .1em` + 大写 + `--text-mute`
- 焦点环：统一 `:focus-visible` 描边 2px + 2px 偏移

### 4.5 焦点态（本次最大可达性缺口）

```css
:where(a, button, input, textarea, select, [tabindex]):focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}
```

输入框与 textarea 用 `:focus` 自身边框变化，不重复描边。

### 4.6 悬停守卫

所有 `:hover` 规则包进 `@media (hover: hover)`，避免移动端悬停黏滞。

### 4.7 加载态

`.loading-block` 由转圈改为**三格骨架卡**（纯 CSS：容器伪元素 2 格 + 原有 `span` 作第 3 格），
渐变流光 `--dur-slow` 循环；容器加 `aria-busy="true"`。

### 4.8 弹窗

遮罩 `--backdrop` + `blur(6px)`；面板 `--surface` + `--radius-lg` + `--elev-3`；
入场 `pop` 动画改为 `--ease-out` 200ms。

### 4.9 表格

表头 `--fs-xs` 大写字距；行分隔 `--line-soft`；悬停行 `--surface-2`；
强调行（`.me`）`--accent-soft`。

### 4.10 滚动条

```css
* { scrollbar-width: thin; scrollbar-color: var(--scrollbar) transparent; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-thumb { background: var(--scrollbar); border-radius: 999px; border: 3px solid transparent; background-clip: content-box; }
```

---

## 五、允许的 JS / HTML 改动清单（共 3 处，逐条可查）

> 主题切换需要 1 个可点击元素，这是「不动 JS」与「要浅色主题」之间唯一的硬冲突。
> 改动全部是**表现层**，不触及路由、接口、业务逻辑。

| # | 文件 | 改动 | 为什么必须 |
| --- | --- | --- | --- |
| 1 | `public/index.html` | 顶栏加 1 个主题按钮（`<button id="themeToggle">` + 双 SVG 图标）；`.loading-block` 加 `aria-busy="true"` | 切换开关无载体；骨架屏需语义 |
| 2 | `public/js/app.js` | 主题读取 / 应用 / 持久化 / URL 覆盖 + 按钮点击事件（约 10 行）；删除按钮与后台「无图」占位去掉写死颜色，改走变量（2 处） | 主题状态；2 处写死色在浅色下失效 |
| 3 | `scripts/shoot.mjs` | 支持 `THEME=light\|dark` 批量出两套截图 | 验收要看双主题 |

**除上述之外，任何业务 JS、HTML 结构、路由、CSS 类名均不得改动。**
CSS 类名全部保持不变，只改样式值 —— 保证后续批次新增 UI 可以直接复用。

---

## 六、明确不做

- 不做主题跟随系统（默认深色 = 产品既定调性，减少一层状态）
- 不做亮色下的图片反相 / 滤镜
- 不动信息架构、导航结构、页面顺序
- 不做动效库、不引入任何 npm 运行时依赖、不引入构建步骤
- 不做浅色主题下的品牌色重设计（琥珀填充保持不变）

---

## 七、验收清单

1. `node scripts/test-api.mjs` → 138 断言 / 0 失败
2. `node scripts/test-unit.mjs` → 30 用例 / 0 失败
3. `node scripts/shoot.mjs` → 22 页 × 2 主题 = 44 张，**零前端错误**
4. 逐页对比深色新版 vs 深色旧版：无布局错位、无文字截断、无对比度塌陷
5. 浅色版逐页检查：琥珀文字、段位徽章、表单边框、表格、弹窗、吐司均可读
6. 键盘 Tab 走查：所有可交互元素均有可见焦点环
7. 开启系统「减少动态效果」后：转场与动画全部停止
8. 移动端（≤720px）：底部导航、瀑布流、卡片无横向滚动条

---

## 八、交付

- 视觉规格文档：`docs/superpowers/specs/2026-11-19-lumen-visual-refresh-design.md`（本文）
- 实施：CSS 为主 + 3 处表现层改动
- 验收材料：44 张截图（深/浅各 22 页）+ 回归测试报告

---

## 九、质感层（第二轮加厚 · 2026-11-19）

> 反馈：「视觉方案太过于简约，可以多丰富一些，但主体 logo 不要变」
> 决策：**只加厚 CSS 工艺**（不动 DOM、不动 logo 图形）+ **胶片颗粒 + 暖光晕**

### 9.1 约束

- **logo 图形零改动**：`.brand-mark` 的 SVG 一个坐标都不改，只加 `drop-shadow` 光晕
- **DOM 零改动**：全部用伪元素与已有元素实现
- **新增颜色一律走令牌**，深浅两套自动切换

### 9.2 新增令牌

| 令牌 | 深色 | 浅色 | 用途 |
| --- | --- | --- | --- |
| `--edge-hi` | `rgba(255,255,255,.07)` | `rgba(255,255,255,.92)` | 卡片顶部内高光边 |
| `--edge-hi-soft` | `rgba(255,255,255,.035)` | `rgba(255,255,255,.6)` | 弱高光边 |
| `--face-grad` | 白 5% → 1.2% 纵向渐变 | 白 85% → 0 | 卡片面渐变 |
| `--face-grad-strong` | 白 9% → 2% | `#ffffff` → `#fbfaf8` | 强面渐变（备用） |
| `--glow-amber` | `rgba(224,167,94,.24)` | `rgba(168,112,42,.22)` | 琥珀辉光 |
| `--glow-amber-soft` | `rgba(224,167,94,.12)` | `rgba(168,112,42,.12)` | 弱辉光 |
| `--grain-opacity` | `.062` | `.052` | 胶片颗粒强度 |

### 9.3 19 项工艺

| # | 工艺 | 实现 |
| --- | --- | --- |
| 1 | 胶片颗粒 | `body::after` + 内联 SVG `feTurbulence`（灰度），`z-index:100`，`pointer-events:none`，普通混合 |
| 2 | 三层暖光 + 暗角 | `body::before` 改为 4 层 radial-gradient，末层为边缘压暗的暗角 |
| 3 | 顶栏暖色渐层 | `background-image` 叠加 5% 琥珀渐变（浅色 8%） |
| 4 | 顶栏底部高光线 | `::after` 琥珀→透明渐变 1px |
| 5 | 品牌光晕 | `.brand-mark` 加 `drop-shadow`，`.brand-cn` 加文字辉光 |
| 6 | 品牌竖分隔线 | `.brand::after` 渐变 1px 竖线（logo 右侧） |
| 7 | 导航激活点发光 | `.mainnav a.active::after` 加 `box-shadow` 辉光 |
| 8 | 主按钮渐变 + 内高光 | 上浅下深的琥珀渐变 + `inset 0 1px 0` + 悬停辉光 |
| 9 | 卡片面渐变 | 8 类表面统一 `background-image: var(--face-grad)` |
| 10 | 卡片顶部内高光 | `box-shadow: var(--elev-1), inset 0 1px 0 var(--edge-hi)` |
| 11 | 图片框加厚 | `var(--elev-2)` + 内描边；悬停升到 `--elev-3` + 琥珀描边 |
| 12 | 悬停底部渐隐 | `.card-media::before` 40% 高黑色渐变，悬停显现 |
| 13 | 页面标题装饰线 | `.page-title::after` 38×2px 琥珀渐变 + 辉光 |
| 14 | 分隔线渐隐 | `.exif` / `.comments-head` 由实线改为渐隐线（伪元素） |
| 15 | 段位徽章渐变 | `color-mix(--tc)` 纵向渐变 + 内高光 |
| 16 | 表单凹进纸面 | 输入框 / 搜索框加 `inset 0 1px 2px` |
| 17 | 选中态渐变 | `.chip.active` / `.seg .active` / `.pick-thumb.on` |
| 18 | 焦点环柔光 | `:focus-visible` 加 `0 0 0 4px var(--ring-soft)` |
| 19 | 数字辉光 | 积分 / 价格 / 统计数加琥珀文字辉光 |

### 9.4 颗粒对照片的影响（已知取舍）

颗粒层 `z-index:100`，位于照片之上，因此**照片也会带上约 6% 的颗粒**。
这是"胶片颗粒"质感的本意，也是摄影社区的调性；但若后续反馈"照片发脏"，
把 `body::after` 的 `z-index` 降到 `1`（位于 `.app` 内容之下）即可只保留界面颗粒 ——
一行改动，不需要改其他任何规则。

### 9.5 第二轮验收

| 检查 | 结果 |
| --- | --- |
| 接口断言 | 138 / 0 失败 |
| 单元用例 | 30 / 0 失败 |
| 截图巡检（深 / 浅） | 22 页 × 2，零前端错误 |
| 键盘焦点环 | 12 / 12 可见 |

