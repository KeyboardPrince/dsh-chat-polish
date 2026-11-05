# DSH 宿主界面规范

**这份文档只讲一件事：DSH 这个宿主的界面长什么样，数字是多少，控件怎么抄。**
写给插件作者。照着做，插件看起来就是宿主自己的一部分。

范围之外的东西不写：功能与业务流程、别的宿主、通用前端建议、某个插件的实现细节。

文档里的数字有唯一来源——**宿主随包发的原文**，和**在这台机器上从宿主包里量出来的值**。
两者冲突以它们为准，这份文档只是整理。凡不是宿主定的，都标了：

- 【宿主定】宿主写下的规矩，照做；想破例先说明理由。
- 【插件约定】宿主没说、由插件自己决定的部分，可以改。

**这一份在仓库里的位置**：本文件是从 `dsh-prompt-editor` 复制来的度量规范，在这里
是 `dsh-chat-polish` 的界面依据（见 `AGENTS.md` 的 UI work 一节）；原点与测量脚本都在
上游仓库的 `.scratch/spec-audit/`——不进版本库，需要时在那里重跑；宿主包的转储不保留，
脚本会重新抽取。宿主升级后请在上游重新测量，把更新同步到这里，别照抄旧数字。

---

## 0. 权威在哪，怎么读宿主的包

### 0.1 宿主随包发的两份原文

| 文件 | 里面是什么 |
| --- | --- |
| `@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md` | 插件开发规范，UI 部分在第 35、36 行 |
| `@deepseek-ai/dsh-client-ui-theme/README.zh.md`（英文 `README.md`） | 主题包每张样式表负责什么 |

第 35 行的原文：

> Style with the theme tokens that `cordis_inspect_query` `Theme` lists (`--dsw-alias-*`); literal
> colors are for artwork only. Copy spacing, type sizes, and row patterns from an existing host page
> of the same kind; the Plugin Manager page is the reference for management lists.

第 36 行是一条长条目（开头是"不要 `require` 任何 Harness Client 包"，最后要求抄过来以后改类名、
只留 token 引用、保留用户依赖的行为，例如 Modal 的焦点与 Esc、`role="switch"` 配 `aria-checked`、
Tooltip 的位置）。

翻成人话：**颜色去宿主那儿领，自己写死的颜色只能用在插画上；间距、字号、行的样式照抄同类宿主页面，
管理列表以插件管理页为参照；抄过来的类名换成自己的招牌，只保留 token 引用，并保留用户依赖的行为。**

### 0.2 主题包的 8 张内联样式表

```
base  corner-shape  design-platform  focus  gradient-shadow-text  onboarding  scrollbar  shiki
```

（源码树里是 `packages/client/ui-theme/src/styles/*.css`，构建后作为内联样式表随包发出。）

### 0.3 变量命名空间：430 个名字，`--dsw-*` 只是其中 403 个

| 命名空间 | 个数 | 是什么 | 插件能不能用 |
| --- | --- | --- | --- |
| `--dsw-*` | 403 | 主题 token：颜色、圆角、焦点环、字体族、阴影、动效值的落点 | **先在这里找** |
| `--ds-*` | 5 | `--ds-transition-duration` / `-fast` / `-slow`、`--ds-ease-in-out`、`--ds-font-family-code` | 能用 |
| `--dsh-*` | 11 | 宿主自己组件的局部变量（`--dsh-scrollbar-width`、`--dsh-content-font-size-secondary`…） | 别借用 |
| `--shiki-*` | 11 | 代码高亮专用 | 别用 |

**别把 `cordis_inspect_query` 的 `Theme` 当成 token 的全集。** 它只列 **14 个**精选别名
（`bg-base` / `bg-layer-1/2` / `bg-overlay` / `border-l1/2` / `brand-primary` / `label-primary` /
`label-secondary` / `state-error|idle|success|warn-primary` / `specific-sidebar-fill`），
而主题包里有 403 个 `--dsw-*`。宿主让你"用 `Theme` 列出的 token"是最低要求，不是上限：
按钮的 `--dsw-alias-button-primary-fill`、菜单的 `--dsw-menu-surface-fill`、轻提示的
`--dsw-alias-toast-bg` 都不在那 14 个里，但它们是宿主自己在用的。**找不到就翻样式表**，
别因为检查工具没列出来就自己造一个颜色。

### 0.4 插件能拿到哪些 builtin（这决定了一些事做不到）

`cordis_inspect_query` 的 `Builtin.listBuiltins` 现查，只有五个：

```
ctx      React      host      styles      console
```

**没有 `react-dom`**，所以 `createPortal` 用不了。宿主自己那些 portal 到 `document.body` 的浮层
（下拉面板、菜单），插件只能留在原地用绝对定位，把宿主的视口矩形换算成自己的坐标（见 5.5）。
写之前先查一遍这五个名字，能省掉一次"照抄宿主源码然后卡在 import 上"。

### 0.5 怎么把宿主包里的文件取出来

量一切的前提。`app.asar` 的头部是一段 JSON，里面每个文件都有 size 和 offset：

```js
// node extract.cjs <路径结尾> <输出文件>
const fs = require('fs')
const ASAR = process.env.DSH_ASAR || 'D:/dsh/resources/app.asar'
const fd = fs.openSync(ASAR, 'r')
const head = Buffer.alloc(16); fs.readSync(fd, head, 0, 16, 0)
const jsonSize = head.readUInt32LE(12)
const hb = Buffer.alloc(jsonSize); fs.readSync(fd, hb, 0, jsonSize, 16)
const base = 16 + jsonSize
const entries = []
;(function walk(node, prefix) {
  for (const [name, value] of Object.entries(node.files ?? {})) {
    const p = `${prefix}/${name}`
    if (value.files) walk(value, p)
    else if (Number.isFinite(Number(value.offset))) entries.push([p, Number(value.size), base + Number(value.offset)])
  }
})(JSON.parse(hb.toString('utf8')), '')
const [needle, dest] = process.argv.slice(2)
const hit = entries.find(([p]) => p.endsWith(needle))
if (!hit) { console.error(`no entry ending with ${needle}`); process.exit(1) }
const [, size, offset] = hit
const buf = Buffer.alloc(size); fs.readSync(fd, buf, 0, size, offset)
fs.writeFileSync(dest, buf)
```

常量的四个文件：

```
node extract.cjs "dsh-client-ui-theme/lib/client.js"               theme.js
node extract.cjs "dsh-web-frontend/dist/assets/index-XXXX.css"     shell.css
node extract.cjs "dsh-client-ui-plugin-manager/lib/client.js"      manager.js
node extract.cjs "dsh-agent-preset/skills/cordis-plugin-development/references/practices.md" practices.md
```

（`index-*.css` 的名字带内容哈希，改版本会变；在头部 JSON 里搜 `"index-` 就能拿到当前名字。）

**读这些文件时有两个坑，两个都让人得出过错误结论：**

1. **源码里写的是 JSX 属性，不是 HTML。** role 长这样：`role: "listbox"`。
   搜 `role="listbox"`（等号）什么都搜不到，看上去就像"宿主没有 listbox"。
2. **`--dsw-*` 不等于"宿主的全部变量"。** 430 个名字里只有 403 个是主题 token（见 0.3）。

---

## 1. 四条不可协商 【宿主定】

### R1. 颜色从宿主那儿领

先在 `--dsw-alias-*` 里找。找不到，说明这个位置的设计有问题，不是"随便挑个接近的"。

> 反例：主按钮底色写 `#4D6BFE`。深色主题下它不跟着变，而且白字压上去只有 2 点几比一。

### R2. 自己写死的颜色只允许用在插画和品牌图形上，而且每一处都要登记

登记表要能两个方向查：表外的颜色不许出现，表里已经没人用的也要删掉。写不出理由，就说明它该被替换。

> 反例：悬停底色写 `rgba(128,128,128,.14)`。宿主有 `--dsw-alias-interactive-bg-hover`。

### R3. 兜底值不是必须的，但写下来就得守三条

- **长度类** token（圆角、宽度这类）：兜底必须**等于宿主的真值**。不一致的话，本地渲染出来的画面
  和用户看到的不是一回事。
- **颜色类** token：兜底只允许是登记过的字面色（颜色有明暗两套，把真值抄进来等于自己养一份调色板）。
- **宿主可能不定义**的 token 必须写兜底，最好再包一层自己的别名（见第九章）。原因：
  **一条声明里的 token 不存在时，浏览器丢掉的是整条属性，不是换成"接近的值"。**

> 反例一：`border-radius: var(--dsw-radius-md, 8px)`。真值是 12px。
> 反例二：`outline: 2px solid var(--dsw-focus-ring-color)` 不写兜底。这个名字在键盘模态下没有定义。

### R4. 实底控件的底色和字色要成对量过

**第一步不是配，是查宿主有没有已经配好的一对。** 主按钮就有：

```
底色  --dsw-alias-button-primary-fill     浅色 #0f1115   深色 #f9fafb
悬停  --dsw-alias-button-primary-hover    浅色 #43454a   深色 #ebeef2
字色  --dsw-alias-label-primary-foreground 浅色 #fff     深色 #0f1115
对比度  18.90:1（浅）/ 18.08:1（深）
```

`label-primary-foreground` 与 `label-primary-inverted` **不是同一个词**：深色下前者 `#0f1115`（近黑），
后者 `#353638`（深灰）。**实底控件上的文字用 `foreground` 那一支。**

宿主没有现成一对时，才回到语义色自己量：

| 底色 | 深色真值 | 配白字 | 配 `label-primary-foreground` |
| --- | --- | --- | --- |
| `--dsw-alias-state-business-primary` | `#4176e6` / `#7aaaff` | 4.23:1 / 2.33:1 | 4.23:1 / 8.12:1 ✔ |
| `--dsw-alias-state-error-primary` | `#ec1313` / `#f25a5a` | 4.50:1 / 3.29:1 | 4.50:1 / 5.75:1 ✔ |
| `--dsw-alias-brand-primary` | `#0f1115` / `#f9fafb` | 18.90:1 / **1.05:1** | 18.90:1 / 18.08:1 ✔ |

几条要说清楚的：

- 门槛取 **4.2:1** 而不是 4.5:1：宿主自己的强调色配白字就是 4.23:1，写 4.5 等于禁止宿主自己的颜色。
- `label-primary-inverted` 能救回强调色（深色下 5.20:1），但 `foreground` 更好，而且和宿主主按钮
  用同一个词，优先用它。
- `brand-primary` 是**墨色**（浅色近黑、深色近白），不要当成"上面压字"的实底去理解。宿主自己的
  开关拿它当**轨道底色**、配滑块 token、不压字，是登记在案的例外（见 5.4）。
  `button-primary-fill` 与 `brand-primary` 当前的值完全相同，但语义不同：按钮用前者、开关用后者，
  不要互相替换。
- `state-error-primary` 深色下自己变浅（`#f25a5a`），所以"改用 `--dsw-static-red-600` + 白字"这件事
  **只在深色下有意义**：浅色下两者本来就是同一个值 `#ec1313`。只有确实要一个深浅两套都不变红的
  按钮时才绕这一道。

> 反例：`background: var(--dsw-alias-state-error-primary); color: #fff`。深色下只有 3.29:1。

---

## 2. 圆角与形状 【宿主定】

### 2.1 六档，全部有 token

```
--dsw-radius-xs 4px    --dsw-radius-sm 8px    --dsw-radius-md 12px
--dsw-radius-lg 16px   --dsw-radius-xl 20px   --dsw-radius-panel 28px
```

`panel` 那一档是给浮层用的：宿主的对话框就是 `border-radius: var(--dsw-radius-panel)`（见 5.7）。

插件只许用这六档，外加两个形状：`50%`（正圆）和 `999px`（胶囊）。要写第八种数值，在页面里说明理由。

宿主自己的包里能找到 `10px`、`7px`、`9px`、`6px`、`1px`、`2px` 这些既不在六档、也不是圆或胶囊的
字面值（历史遗留），**不要跟着抄**：字面值不跟主题的圆角阶梯走，抄错一个数没人发现。

### 2.2 corner-shape：宿主会改掉所有圆角的形状

宿主源码树的 `corner-shape.css`（主题包 8 张内联样式表之一）内容如下：

```css
@supports (corner-shape:superellipse(1.5)){
  :root{--dsw-corner-shape:superellipse(1.5)}
  *,:before,:after{corner-shape:var(--dsw-corner-shape)}
}
```

通配选择器把**全应用每个元素**的圆角形状改成超椭圆。所以：

- 只写 `border-radius:999px` **得不到真胶囊**，会被画成超椭圆，边角比宿主的控件更"方"。
- 要得到几何意义上的圆，必须显式加 `corner-shape: round`。宿主自己在 55 处这么写，
  它的开关就是其中之一：`border-radius:999px;corner-shape:round`。
- 圆形（`border-radius:50%`）同理：宿主那 4 处 `border-radius:50%` 无一例外都配了这一句。
- 这不是建议，宿主有检查在管：主题包 README 原文说"正圆和胶囊半径会被超椭圆改形，所以在各自的
  组件样式表里把 `corner-shape: round` 和半径配成对，corner-shape 样式表的检查在每个包的样式表上
  强制这条配对"。

规矩：**胶囊和圆形一律成对写 `border-radius` + `corner-shape:round`；卡片、按钮、输入框照常走六档、
不加这一句**（它们的超椭圆圆角正是宿主的观感）。`corner-shape` 是形状，不是档位。

> 反例：只写 `border-radius:999px`。形状被全局规则接管，你的胶囊和宿主的胶囊长得不一样，
> 而且看代码看不出问题。

### 2.3 描边一律是 0.5px

宿主结构性的描边全是 `.5px`，边框颜色取 `--dsw-alias-border-l1` 到 `-l4`。
整包唯一出现 `1px` 的地方是 `border: 1px solid transparent`（占位用的，为了布局稳定），
没有一处可见的 1px 实线。**插件也别写 `1px solid`。**

---

## 3. 尺度：拿同类宿主页面当尺子 【宿主定方法，插件定数值】

宿主**没有**间距和字号的 token，所以这两样只能"照抄同类宿主页面"。管理列表和插件设置页的尺子是
**插件管理页**，实测值域（211 条规则的并集）：

```
间距      0  2  4  6  8  10  12  14  16  20  24  32     ← 注意不是"只许 4 的倍数"
字号      10  11  11.5  12  12.5  13  13.5  14  15  18  20
行高      16  18  20  22  26  28
控件高度  20  24  28  32  40  44  48
```

几条边界，别当成"值域里没写就不许用"：

- 间距的 `0` 是显式清零（`margin:0`）用的；`2px` 是管理列表的行距。
- 字号里有 `11.5px`（小徽标一类），别漏。
- 行高还有 `line-height:1` 这种纯比值用法（图标对齐），不进上面这串。
- 高度还有 `12/16/18px`（图标框）和 `72px`（管理页"添加方式"菜单项），都不是控件高度。

页面级留白也照参照页：左右 `clamp(24px, 4vw, 48px)`，底部 48px，块与块之间 32px。

**换页面类型就要重新量**：对话类页面、设置页的尺子和插件管理页不完全一样（设置页见 6.1）。
量法见 0.5，量完把数字写进你自己的实现注释里，别只留在脑子里。

---

## 4. 行：宿主有两种，别混用 【宿主定】

### 4.1 管理列表行（插件管理页实测）

```
列表       单列，行与行间隔 2px
行         圆角 xl(20px)，左右各向负方向探出 8px
行头       flex 居中，间隔 14px，内边距 8px
行主列     flex: 1，竖排，标题与副标题之间 4px
标题       14px / 20px，字重 500，单行省略
副标题     13px / 18px，三级文字色，单行截断
行尾       inline-flex，间隔 8px，靠右
前导图标   48×48，圆角 lg(16px)，0.5px 描边（颜色 border-l3）
小标题     14px / 22px，字重 500
空状态     13px / 20px，三级文字色
```

**这一行没有悬停底色。** 行本身没有 `:hover`，`background` 是透明的；整行能点是靠里面那个按钮上的
`:after` 覆盖层（`position:absolute; inset:0`），焦点环也画在那一层上（`outline-offset:2px`）。
悬停面不是这一行的组成部分，别自己加一个。

### 4.2 设置行（宿主自己的 `PreferenceRow` 实测）

```
行        flex 居中，间隔 8，内边距 16px 0，
         下边缘 0.5px solid var(--dsw-alias-border-l2)   ← 用分隔线，不用卡片盒子
行主列     flex: 1，竖排，间隔 4，min-width: 0，右内边距 48   ← 给控件留一条不与文字重叠的通道
标题       14px / 22px，字重 400，一级文字色
说明       12px / 18px，字重 400，三级文字色
行尾       控件，靠右、不伸缩
```

**一整串设置行之间不要再加间距。** 每行自带 16px 上下内边距，行挨着行排，那条分隔线就是行与行的
边界；外层再来一个 `gap: 16` 会让行距翻倍，整页松散。行与行靠线分，不靠留白分。

设置行右侧的控件就是 5.5 那个下拉触发钮，或者 5.4 那个开关。

---

## 5. 控件：实测数字 【宿主定】

| 控件 | 抄什么 | 必须保留的行为 |
| --- | --- | --- |
| 按钮 | 默认 36 高、圆角 md、`0 14px`；sm 档 28 高、圆角 sm、`0 10px` | 禁用还在（`opacity:.4`），不是消失 |
| 图标按钮 | 28×28，圆角 sm，无边框，居中 | 选中态要有**看得见**的样式，不能只靠 `aria-pressed` |
| 切换按钮 / 筛选排 | 一排各自的按钮，一次只亮一个：亮的那颗 `color: label-primary` + `background: interactive-bg-hover`（强调型用 `color: state-business-primary`） | `[aria-pressed]` 要真的有条样式；`role="group"` 兜住一排 |
| 开关 | 36×20，圆角 999 + `corner-shape:round`，滑块 16、内边距 2、无边框 | `role="switch"` + `aria-checked` |
| 下拉 | 触发钮 36 高、圆角 md、无边框、填 `bg-module-platform`；面板见 5.5 | 不能用原生 `<select>`；面板要夹在视口内 |
| 胶囊 / 标签 | 标签 `padding:1px 8px`、11/17、字重 500、无边框；胶囊 24 高、`0 8px`、12/18 | 颜色跟着文字的取值走 |
| 对话框 | 遮罩 `bg-mask-1` + `--dsw-mask-blur`，面板圆角 panel、`bg-layer-2` | 焦点进入、Esc 关闭、关闭后焦点回原位 |
| 提示条 | 一行字 + 左侧图标 | 报错用 `role="alert"` |
| 轻提示 | 顶部居中，不是底部 | `role="status"` |
| 空 / 加载 / 出错 | 三个不同的句子，各写各的 | 见 6.3 |

### 5.1 按钮

宿主的 `Button` 组件（外壳样式表 `_button_1rv3m_*` 一族）：

```
底座      display:inline-flex 居中，gap 4，border:0，
         border-radius: var(--dsw-radius-md)，padding: 0 14px，
         font-size 14px / line-height 22px，color: label-primary，背景透明
尺寸      md（默认）height 36
         sm            height 28，圆角 sm，padding 0 10px，字号 12 / 行高 18
变体      primary   background: var(--dsw-alias-button-primary-fill)
                    hover: var(--dsw-alias-button-primary-hover)
                    color: var(--dsw-alias-label-primary-foreground)
         outline   border: .5px solid var(--dsw-alias-border-l3)，背景透明
         ghost     hover: var(--dsw-alias-interactive-bg-hover)
                    active: var(--dsw-alias-interactive-bg-active)
         toolbar   background: var(--dsw-alias-button-tool-bar-fill) / -hover
禁用      opacity: .4；cursor: not-allowed（不是把底色换掉）
悬停      换底色，不加过渡（宿主这一族没有 transition）
```

一个对话框底部的动作按钮还有一条：`min-width: 72px`。

### 5.2 图标按钮

```
尺寸      28×28，圆角 sm，border: 0，居中（外壳里那个带 6px 内边距）
颜色      普通 label-caption / label-secondary；危险动作 state-error-primary
悬停      background: interactive-bg-hover（危险动作 interactive-bg-hover-danger）
禁用      opacity: .5；cursor: default
```

只有图标时必须有 `aria-label`，名字和它做的事一致。

### 5.3 切换按钮与筛选排

宿主没有"一个胶囊装几个按钮"的分段控件。它有的是**一排各自独立的按钮**：筛选、视图切换、
自动刷新这类，选中态由 `[aria-pressed=true]` 决定。

```
亮着的    color: label-primary  +  background: interactive-bg-hover
          强调型另可用  color: state-business-primary
一排      外面套 role="group"，每个按钮自己的 aria-pressed 要真的有对应样式
```

### 5.4 开关

```
轨道   36×20，padding 2，border 0，border-radius 999px，corner-shape:round
关     轨道 background: var(--dsw-alias-border-l3)
       滑块 background: var(--dsw-alias-switch-thumb)
开     轨道 background: var(--dsw-alias-brand-primary)
       滑块 background: var(--dsw-alias-label-primary-foreground)
滑块   16×16，border-radius 50%，corner-shape:round，
       开启时 transform: translate(16px)，过渡 transition: transform .12s ease
禁用   opacity: .5；cursor: default
焦点   outline-offset: 2px
```

**两个状态的滑块是两个不同的 token，这是最容易抄错的一处。** 只用一个 `switch-thumb`，深色主题下
开启态就是"近白轨道 + 灰滑块"（`switch-thumb` 深色 `#adb2b8`），而宿主是"近白轨道 + 近黑滑块"
（`label-primary-foreground` 深色 `#0f1115`）。读样式表时注意那条选择器前缀
`[aria-checked=false] .thumb`：它只管关闭态。

**轨道没有过渡，只有滑块动。** 想跟宿主一样就别给轨道加 `transition`。

### 5.5 下拉

**不要用原生 `<select>`。** 它弹出的那一层由系统绘制：方角、蓝底高亮、没有对勾，CSS 完全够不着。
宿主的设置行用的是自己画的菜单。

触发钮（宿主的 `PreferenceRow` 里那个 `.selector`）：

```
高 36，圆角 md(12)，border 0，
background: var(--dsw-alias-bg-module-platform)，
内边距 0 14，与箭头的间隔 12，字号 14/22，
悬停 background: var(--dsw-alias-interactive-bg-hover)
箭头   14×14，viewBox 0 0 16 16，strokeWidth 1，stroke currentColor，
       path: M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6
       打开时箭头不翻转（宿主不翻）
```

面板（宿主原生菜单实测）：

```
圆角 lg(16)，内边距 4，最小宽 144，border 0
上限：宽 min(360px, 100vw - 32px)，高 min(360px, 100vh - 96px)，超出滚动
box-shadow: var(--dsw-elevation-prominent)
background: var(--dsw-menu-surface-fill)
backdrop-filter: var(--dsw-menu-backdrop-filter)   (= blur(40px) saturate(150%))
选项：最小高 34，内边距 6 8，圆角 md，13/20，悬停 background: var(--dsw-alias-interactive-bg-hover)
选中：不加底色（宿主的 `._selected` 就是 `background: transparent`），行尾一个 14×14 的对勾
```

对勾的 path（`IconCheckOutlineRegular`，14×14、viewBox 16、strokeWidth 1）：

```
M2.25 8.5L5.49732 11.7473C5.90519 12.1552 6.57263 12.1344 6.95426 11.7018L13.75 4
```

**面板底色必须用 `--dsw-menu-surface-fill`，不能用 `--dsw-alias-bg-overlay`。** 前者是半透明的菜单
填充（深色 `#43454a73`，只有 45% 不透明）配 40px 背景模糊，压在深色页面上读起来近乎全黑；
后者是不透明的浮层色，同一个页面里会变成一块明显偏亮的灰板。

**摆放要夹进视口。** 宿主（外壳里的 `b_`）的做法是：量出触发钮和面板的矩形，算出"锚点下方 4px、
右边缘对齐"的视口矩形，四边各留 12px 边距夹回来，高度上限取 `min(360px, 锚点下方剩余空间)`，
然后面板打开期间每帧重算（外加 scroll 捕获与 resize 监听）。长菜单因此永远够得着，不会挂到窗口下面。

宿主的实现是 portal 到 `document.body` + `position: fixed`；**插件做不到**（0.4：没有 `react-dom`）。
插件的做法是同一个视口矩形**减去触发钮的原点**，变成触发钮坐标系里的 `left`/`top` 再绝对定位，
夹取和每帧重算照抄。面板在算出来之前先渲染成 `{visibility: hidden; left: 0; top: 0}`
（宿主的占位常量也是这么写的），否则会先闪一下在错的位置。

**滚动**

面板自己会滚时，必须写 `scrollbar-gutter: stable`。面板是"内容撑开"的，滚动条一出现就占掉宽度，
面板整体加宽、左边缘和文字一起横移。宿主的做法就是在所有滚动区域预留这条槽（全包 16 处
`scrollbar-gutter`，13 处是 `stable`）。宿主的滚动条本身也窄：全局 `body{--dsh-scrollbar-width:5px}`
配 `::-webkit-scrollbar{width:var(--dsh-scrollbar-width)}`，所以偏移量正好 5px。

**语义**

值选择用 `menu` + `menuitemradio` 配 `aria-checked`（宿主自己的模型挑选菜单就是这么写的）；
长列表、可过滤、要键盘活动焦点的用 `listbox` + `option` 配 `aria-activedescendant`
（宿主的命令菜单与候选菜单用的是这套）。`combobox` 宿主也用过（会话检查器里的输入型选择）。
怎么查宿主用了哪些 role 见 0.5 的坑一。

必须有的行为：打开时焦点落在当前选中项，方向键在选项间走动并循环，Esc 关闭并把焦点还给触发钮，
点面板外面关闭。

### 5.6 胶囊与标签

```
标签      inline-flex 居中，border-radius 999px + corner-shape:round，
         padding: 1px 8px，font-size 11px / line-height 17px，font-weight 500，
         无边框、无底色
胶囊      height 24，padding: 0 8px，圆角 999 + corner-shape:round，
         字号 12 / 行高 18，color: label-secondary，background: bg-layer-2
```

宿主这两种都**没有边框**。要画"有边框的胶囊"没有参照，属于自己定的，得说明理由。

### 5.7 对话框

```
遮罩      position:absolute; inset: var(--dsh-frame-chrome-top, 0px) 0 0;
         backdrop-filter: var(--dsw-mask-blur)
         ::after 铺满 inset:0，background: var(--dsw-alias-bg-mask-1)
         进出场 animation: .2s cubic-bezier(.4, 0, .2, 1)
面板      display:flex 竖排，gap 20，width: min(380px, 100%)，
         padding: 0 0 24px，overflow: hidden，border: 0，
         border-radius: var(--dsw-radius-panel)      ← 28px
         background: var(--dsw-alias-bg-layer-2)
         box-shadow: var(--dsw-elevation-prominent)
         进出场 animation: .2s cubic-bezier(.4, 0, .2, 1)
         :focus { outline: none }
页头      flex 居中，space-between，gap 8，padding: 22px 14px 12px 24px
标题      margin 0，font-size 16 / line-height 24，字重 500，一级文字色
正文      flex 竖排，min-width: 0，margin-top 20，padding: 0 24px
页脚      flex 居中，右对齐，gap 8，padding: 0 24px（动作按钮 min-width: 72px）
```

`min(380px, 100%)` 是宿主那几种窄对话框的宽。内容确实更宽的（例如并排对照两段文字）可以放宽，
但**圆角、底色、没有边框、阴影、三层内边距照上面抄**；确认类对话框的肯定动作穿宿主的 primary 变体
（`_save_ft7vz_32` 那种实底），否定的用 outline/ghost。

内边距长在三行上、不长在面板上，这一点只有照抄才像：面板自己的 `padding` 只有底部 24px，
页头 22/14/12/24、正文与页脚各 `0 24px`。正文要能自己滚（`min-height: 0` + `overflow-y: auto`），
面板 `overflow: hidden`——否则一屏装不下的对话框会被裁掉，最后一行按钮点不到。

必须在意的行为：打开时焦点进入对话框、Esc 关闭、关闭后焦点回到打开它的那个控件、
Tab 不跑出去。

### 5.8 提示条与轻提示

**提示条**（页面内的错误/警告）：一行字，报错用 `role="alert"`；行内布局 `display:flex`、
`gap:10px`、颜色取 `state-error-primary`。它旁边的说明文字是 13/20 三级文字色。

**轻提示**（全局浮层）：

```
位置      position:fixed；top:40px；left:50%；transform:translate(-50%)  ← 顶部居中
         z-index 1100，pointer-events:none，宽 max-content
外观      内边距 12px 16px，圆角 lg(16px)，字号 14 / 行高 22
         background: var(--dsw-alias-toast-bg)；color: var(--dsw-alias-toast-label)
         box-shadow: var(--dsw-shadow-lv3)
动效      进场 .16s ease-out，停 var(--dsh-toast-hold, 3s) 后用 1s 淡出
```

**它是顶部居中，不是底部。** 用专属的 `toast-bg` / `toast-label` 一对 token，阴影是 `lv3`
（不是浮层的 `lv2`）。语义用 `role="status"`。

---

## 6. 页面骨架 【宿主定，实测】

宿主自己的两个页面类型，插件照着摆就不会突兀。

### 6.1 设置页（插件设置区实测）

```
分区      max-width: 760px；竖排，间隔 12px
大标题    font-size 18px，字重 600，margin 0
说明句    color: label-tertiary，font-size 13px，margin 0
页签栏    flex、底部对齐、间隔 22px，
         border-bottom: .5px solid var(--dsw-alias-border-l2)，margin-top 2px
页签      padding: 7px 1px 9px，字号 13 / 行高 20，三级文字色
         悬停与选中都变一级文字色
         下划线是 ::after：高 2px，background: label-primary，
         border-radius: 2px 2px 0 0，bottom: -1px，left/right 0
         焦点环 outline-offset: 2px、border-radius: 2px
面板      padding-top: 2px
卡片列表  竖排，间隔 10px
分组内    间隔 10px；分组标题 font-size 15 / line-height 22，字重 600
空态      color: label-tertiary，font-size 13px，margin 0
```

设置页的行用 4.2 那种设置行；一个分区就是"大标题 + 说明句 + 页签栏 + 设置行"。

### 6.2 管理页（插件管理页实测）

```
页面      竖排，间隔 32px，padding: 0 clamp(24px, 4vw, 48px) 48px，overflow: auto
页头      flex 可换行，space-between，顶部对齐，间隔 16px，
         padding-top: 28px（macOS 上再加 var(--dsh-frame-top-clearance, 0px)）
页标题    font-size 20 / line-height 28，字重 500，margin 0
页说明    color: label-secondary，13 / 20，与标题间隔 4px，margin: 4px 0 0
工具行    右对齐，间隔 16px，white-space: nowrap
分组标题  14 / 22，字重 500
列表与行  见 4.1
状态行    13 / 20，三级文字色
```

### 6.3 空、加载、出错，三个不同的句子

三个状态必须各写各的，不能让列表位置什么都不说：

- **空**：一句话说清"为什么空"和"下一步去哪"，三级文字色 13/20，不用插图。
- **加载**：骨架块，不是空白。骨条圆角 xs、高 12px 左右，图标和动作位按真实控件的尺寸占位
  （例如 36×20 的动作位），宿主自己的骨架是脉冲式闪烁。
- **出错**：说清问题和出路。行内的用 `role="alert"`，颜色取 `state-error-primary`；
  一时性的浮层用 5.8 的轻提示配 `role="status"`。

---

## 7. 无障碍与焦点 【宿主定】

### 7.1 焦点环

宿主主题包的 `focus.css`（8 张内联样式表之一）只管颜色和宽度：

```css
:root{--dsw-focus-ring-width:2px}
:focus-visible{
  outline-color: var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-width: var(--dsw-focus-ring-width)
}
html[data-input-modality=pointer] body :focus-visible:not(:read-write){
  --dsw-focus-ring-color: transparent;
  outline-color: #0000
}
```

`--dsw-focus-ring-color` 在键盘模态下**没有定义**（全包只声明过一次，就是上面那条指针模态的
`transparent`），所以 `outline-color` 里的兜底才是真正生效的颜色。这一句是全局无前缀选择器，
插件的元素自动就拿到了颜色和宽度，**不用自己再写一遍**。

**`outline-offset` 不在主题里，是每个控件自己加的，别照抄一个数当通用值**（实测分布）：

```
2px    开关、复选框、可复制块、整行覆盖层（最常见）
1px    部分按钮、插件管理页的图标按钮与删除按钮
3px    图片按钮
-2px   页签、行内文本
-1px   个别地方
```

**要抄就跟你要抄的那个控件保持一致**：抄开关就用 `outline-offset: 2px`，抄页签用 `2px` 配
`border-radius: 2px`。个别宿主样式直接写 `outline: 1px solid …` 而不是用宽度 token，别跟着学。

### 7.2 可访问名和键盘

- **可访问名和看得见的文字一致**；只有图标时另起名字（`aria-label`），名字说清它做什么。
- **能点的必须是 `button` 或带 role 的可聚焦元素**，`tabindex` 不要正数。
- 一排切换按钮外面套 `role="group"`；开关是 `role="switch"` + `aria-checked`。
- 对话框：焦点进入、Esc 关闭、关闭后回原位、Tab 不跑出去。
- 下拉：打开时焦点落在选中项、方向键循环、Esc 还焦点、点外面关闭。

---

## 8. 动效 【宿主定 + 插件约定】

主题包里声明的三个时长与一条缓动：

```
--ds-transition-duration        .2s
--ds-transition-duration-fast   .1s
--ds-transition-duration-slow   .3s
--ds-ease-in-out                cubic-bezier(.4, 0, .2, 1)
```

**但宿主自己的组件大多不用这四个名字。** 全量量外壳样式表，`transition` 里出现的字面时长是：

```
.12s ×7    .16s ×4    .1s ×3    .18s ×2    .15s ×1
缓动：ease-out ×9    ease ×8    linear ×1    ease-in-out ×1
```

开关的滑块就是写死的 `transition: transform .12s ease`。**用 token 的是动画那一侧**，
比如对话框进场的 `animation: … var(--ds-transition-duration) var(--ds-ease-in-out)`。

所以规矩分两半：

- **【宿主定】**把宿主的某个控件整个抄过来时，过渡连同它的 `.12s ease`（或者"没有过渡"）一起抄，
  那才叫跟宿主一样。
- **【插件约定】**插件自己新写的动效收敛到**一个**时长：过渡用 `-fast`（`.1s`），
  进出场这类动画用 `-duration`（`.2s`），缓动统一 `--ds-ease-in-out`。出现第三个时长要说明理由。

另外：只动颜色与位移，不动会引起重排的属性；尊重 `prefers-reduced-motion`。

---

## 9. 插件的变量层 【插件约定】

命名用 `--dsh-plugin-*`，**定义在自己的根元素上，永远不要写 `:root`**（那会泄进宿主和其它插件）。
值是第三章量出来的。

```css
.your-plugin-root {
  /* 四条阶梯（值域见第三章） */
  --dsh-plugin-space-2: 2px;   --dsh-plugin-space-4: 4px;   --dsh-plugin-space-6: 6px;
  --dsh-plugin-space-8: 8px;   --dsh-plugin-space-10: 10px; --dsh-plugin-space-12: 12px;
  --dsh-plugin-space-14: 14px; --dsh-plugin-space-16: 16px; --dsh-plugin-space-20: 20px;
  --dsh-plugin-space-24: 24px; --dsh-plugin-space-32: 32px;
  --dsh-plugin-text-10: 10px;  --dsh-plugin-text-11: 11px;  --dsh-plugin-text-11-5: 11.5px;
  --dsh-plugin-text-12: 12px;  --dsh-plugin-text-12-5: 12.5px; --dsh-plugin-text-13: 13px;
  --dsh-plugin-text-13-5: 13.5px; --dsh-plugin-text-14: 14px;  --dsh-plugin-text-15: 15px;
  --dsh-plugin-text-18: 18px;  --dsh-plugin-text-20: 20px;
  --dsh-plugin-leading-16: 16px; --dsh-plugin-leading-18: 18px; --dsh-plugin-leading-20: 20px;
  --dsh-plugin-leading-22: 22px; --dsh-plugin-leading-26: 26px; --dsh-plugin-leading-28: 28px;
  --dsh-plugin-control-20: 20px; --dsh-plugin-control-24: 24px; --dsh-plugin-control-28: 28px;
  --dsh-plugin-control-32: 32px; --dsh-plugin-control-40: 40px; --dsh-plugin-control-44: 44px;
  --dsh-plugin-control-48: 48px;

  /* 单值 */
  --dsh-plugin-radius-pill: 999px;
  --dsh-plugin-motion: var(--ds-transition-duration-fast);
  --dsh-plugin-ease: var(--ds-ease-in-out);

  /* 宿主可能不定义的 token，各包一层并带本地默认值（R3）。一个名字一个默认值，
     两处用同一个名字就不可能给出两个不同的兜底。 */
  --dsh-plugin-accent: var(--dsw-alias-state-business-primary, #4176e6);
  --dsh-plugin-danger: var(--dsw-static-red-600, #ec1313);
  --dsh-plugin-on-accent: var(--dsw-alias-label-primary-foreground, #fff);
  --dsh-plugin-scrim: var(--dsw-alias-bg-mask-1, #0000003d);
  --dsh-plugin-elevation-menu: var(--dsw-elevation-prominent, 0 0 0 .5px #00000029, 0 3px 8px 0 #0000000a, 0 0 20px 0 #0000000d);
  --dsh-plugin-elevation-dialog: var(--dsw-elevation-panel, 0 0 0 .5px #00000029, 0 3px 8px 0 #00000008, 0 0 16px 0 #00000005);
  --dsh-plugin-shadow-chip: var(--dsw-shadow-lv1, 0 2px 4px 0 #0000000d);
  --dsh-plugin-shadow-float: var(--dsw-shadow-lv2, 0 4px 12px 0 #00000005, 0 2px 8px 0 #0000000a);
}
```

几条注意：

- **这是模板，不是必须逐条抄的清单。** 只定义你真正用到的名字。如果插件的动效全是从宿主控件抄来的
  （它们各自带自己的时长），那就一个 `--dsh-plugin-motion` 也不要定义。
- 阴影类兜底写的是宿主的真值（`--dsw-shadow-lv1` = `0 2px 4px 0 #0000000d` 等），别凭感觉编一个。
  elevation 的第一段 `0 0 0 .5px …` 是那条描边，它读 `--dsw-elevation-stroke-color`；
  宿主在深色下把那个 token 抬成 `border-l3`，兜底里写的是浅色值。
- 颜色类兜底取浅色真值即可（浅色下 `bg-mask-1` 是 `#0000003d`，深色是 `#00000080`）。
- `--dsh-plugin-*` 这个名字空间是**约定**，没有运行时维护它。改名字请连同这份文档一起改。
- 宿主自己用 `--dsh-*` 装组件局部变量，`--shiki-*` 给代码高亮，两个都别借用。

---

## 10. 上线前自查

- [ ] 样式表里没有任何颜色字面量，除非它在登记表里，且表里没有闲置条目
- [ ] 每个 `var()` 的名字都真的存在（`--dsw-*` 那 403 个里查得到，或自己定义过）
- [ ] 长度类兜底与宿主真值一致；阴影/浮层的兜底不是自己编的
- [ ] 圆角只出现六档、`50%`、`999px`；其中 `50%` 与 `999px` 都成对写了 `corner-shape:round`
- [ ] 结构性的描边都是 `.5px`，没有 `1px solid`
- [ ] 实底控件的对比度两种主题下都 ≥ 4.2:1，而且先查过宿主有没有配好的那一对
- [ ] 抄来的控件，过渡时长与缓动和宿主一致；自己新写的动效只用一个时长
- [ ] 行内部按第四章的数字排（设置页的行按 4.2，管理列表的行按 4.1）
- [ ] 设置行之间没有额外间距，靠分隔线分行
- [ ] 下拉面板用 `--dsw-menu-surface-fill` + `--dsw-menu-backdrop-filter`，不是 `bg-overlay`
- [ ] 下拉面板夹在视口内（12px 边距），超出部分自己滚，且写了 `scrollbar-gutter: stable`
- [ ] 没有用原生 `<select>`；role 按列表长短挑过（5.5）
- [ ] 焦点环的颜色与宽度靠主题的 `focus.css`，`outline-offset` 与所抄控件一致
- [ ] 空、加载、出错三个句子都在，且各不相同
- [ ] 键盘能走完一遍，对话框能 Esc 关掉且焦点回位

---

## 11. 宿主升级后要重做三件事

1. **重新量参照页**：插件管理页与设置页的间距、字号、行高、控件尺寸都可能变（第三、四、六章的
   数字就是量出来的）。
2. **重新生成 token 快照**：宿主会增删 token，也可能改值（第 0.3 节那张表里的数字会变）。
   快照按命名空间分开存（`--dsw-*` / `--ds-*` / `--dsh-*` / `--shiki-*`），否则"这个名字宿主管不管"
   说不清。生成方式是读主题包那 8 张内联样式表，收集所有 `--*` 名字、每个"值是纯长度"的 token 的
   浅色真值、每个能解析成十六进制颜色的 token 的浅色与深色值。快照进了版本库，`npm test` 就不需要
   机器上装着宿主也能跑；升级时重新生成一次，diff 就是"宿主改了什么"。
3. **重跑带日期的实测**：本文档里 `2026-10-28` 那些数字（圆角、开关、按钮、胶囊、下拉、对话框、
   两种行、页面骨架）都是量出来的，脚本重算一遍比读文档可靠。

三件事都用脚本做，不要靠眼睛。脚本生成的结果进版本库，diff 会告诉你变了什么。
