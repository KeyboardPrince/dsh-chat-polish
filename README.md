<p align="center">
  <img src="icon.svg" alt="dsh-chat-polish" width="80">
</p>

<p align="center">
  <strong>中文</strong> | <a href="README.en.md">English</a>
</p>

# dsh-chat-polish

DeepSeek Harness 插件：**在聊天输入框里加一个星形润色按钮**。点一下，把你打的草稿改写成一条清楚、完整的消息，就地替换回输入框。

没有复杂菜单，默认零设置——用哪一档，由模型先快速分类，再按对应单档提示词改写。可选的设置只有一个，在插件详情页里：**润色模型**；不动它，一切照旧。

## 安装

需要 DeepSeek Harness `>=0.2.1-rc.2 <0.4.0-0`（在 `package.json#engines.dsh` 中声明）、Node.js 18+。三种装法任选。

### 方式一：npm 包名（推荐）

包名 `dsh-chat-polish`。在 DSH 侧栏「插件」页点 **Add plugin** 填入这个包名，或用 CLI（`dsh plugin` 会把参数转发给 profile 目录里的 `pnpm`）：

```sh
dsh plugin --profile <你的 profile 名> add dsh-chat-polish
```

常见 profile 名如 `web`、`desktop`、`tui`、`headless`。

### 方式二：GitHub 仓库

在 DSH 侧栏「插件」页点 **Add plugin**，填入 `github:KeyboardPrince/dsh-chat-polish`；或用 CLI：

```sh
dsh plugin --profile <你的 profile 名> add github:KeyboardPrince/dsh-chat-polish
```

想锁定版本可以钉住 commit：`github:KeyboardPrince/dsh-chat-polish#<40 位 sha>`。

### 方式三：本地目录（开发改代码 / 桌面端本地安装）

```sh
git clone https://github.com/KeyboardPrince/dsh-chat-polish.git
dsh plugin --profile <你的 profile 名> add ./dsh-chat-polish
```

如果你使用的是桌面版插件管理器，也可以直接用本地安装入口（`install_bundle`），目标指向克隆下来的 `dsh-chat-polish` 目录（桌面端的 profile 归插件管理器管，CLI 不会动它）。

> 装完后 DSH 会自动把包名追加进该 profile 的 `dsh.profile.bundles`。如果没有开启 HMR，重启 DSH 或硬刷新浏览器（`Cmd/Ctrl+Shift+R`）即可生效。

### 验证装好了

在聊天输入框里打任意文字，右侧模型选择器旁会出现一个星形润色图标；点击即可就地润色，旁边出现撤销箭头；在「插件」详情页里可以看到「润色模型」设置项。

## 核心特性（它做什么）

- **两步自动分档，互不干扰。** 点一下把草稿发出去后分两步执行：第一步用短路决策树极速判断它属于哪一档（`temperature: 0`、极短输出），第二步只带该档位对应的精简规则做改写，避免多档规则互相打架。判据是「结果要满足什么」，不是草稿有多短：
  - **保守（Conservative）**：问句、只想要答案/解释的请求、写给人的消息——只重组表达、修正错别字与语法，保留原草稿的对象、人称与语气，不加任何要求、事实或句子，也不把写给人的话改成助手腔。
  - **标准（Standard）**：普通任务（含礼貌请求、单点修改、外观微调、文案整理）——理顺任务描述，保留「能不能/是否可以」等商量语气，有帮助时可点明输出形式（如代码、diff、列表），但不编造路径或位置，也不加健壮性要求（不补边界情况、错误处理、排查步骤、测试）。
  - **扩写（Expand）**：带两个以上功能/逻辑要求、或需要跑起来验证的开发任务——在标准档基础上，仅在存在真实工程空缺时按需补充至多 2 条与当前任务直接相关的简洁质量/验收标准，绝不凑数写空泛套话；且绝不私自补「会动数据或运行环境」的动作（过期日志、清写数据行、覆盖文件、改线上设置等）。
- **代码块物理保护。** 草稿中闭合的 `` ``` `` / `~~~` 代码块在发给模型前会自动替换为无冲突占位符，拿到结果后再逐字符原样还原，既省时间又杜绝模型改缩进或漏行；其余路径、日志、堆栈、URL、ID 也会原样保留。
- **边界隔离与套话清理。** 用 `<draft>` 标签隔离草稿正文，防止模型把草稿当成问题直接回答；若模型在首行或末行多输出了独立的中英文开场白（如「好的，以下是润色后的版本：」）或结尾客套话（如「需要我再调整吗？」），会自动剥离干净再写回输入框。
- **优先关闭思考档位。** 无论是「跟随对话模型」还是指定「专用润色模型」，润色请求都不会继承会话的高思考档位；只要模型声明了关闭思考开关（`off` / `none` / `disabled`），就优先请求关闭思考，否则优先降到 `minimal` / `low` 以保证响应速度，再否则走模型默认。
- **去 AI 味（中英文）。** 内置中英文高频 AI 腔词表与句式提醒（中文取自 MIT 许可的 Humanizer-zh 技能，同时覆盖英文 `delve`、`seamlessly`、`leverage` 等信号词），保持工程术语原意。
- **缺信息就问，但豁免工作区与多轮指代。** 独立任务缺少核心意图、范围或规则（即使读工作区也无法推断，如「优化一下性能」「批量重命名图片」未给规则）时，在末尾加一句请助手先确认的话，而不是替你编造；草稿带附件或指向当前工作区/前文上下文（如「这个 README」「这个函数」「这段 SQL」「刚才那个」「上面的文件」）时不加这句。
- **生成期三条不变式。** 约束模型在生成时保证：事实/数字/路径/条件/否定不变、不超出所选档位乱加内容、粘贴块与占位符逐字符一致。

## 交互与设置

- 草稿非空时才显示润色图标；草稿清空自动隐藏。
- 点一下开始润色；**再点一次取消**正在进行的调用。
- 结果**就地替换**草稿；旁边出现撤销箭头，一键放回润色前的原文，下一次编辑后失效。
- 请求进行中如果你修改或清空了草稿，会立即中止请求并给出轻提示，不会覆盖你新打的内容。
- 超过 8000 字符的草稿直接在客户端拒绝并提示。
- 失败给出明确错误提示，草稿保持原样。
- **润色模型**是全局一份设置，只在插件详情页出现（DSH 设置表单里没有它），支持按服务商/模型名搜索过滤。默认「跟随对话模型（默认）」；也可指定专用润色模型并点击**保存**生效。若已保存的专用模型从 profile 中移除，点润色会明确报错而不悄悄退回默认模型，在详情页重选并保存即可恢复。

## 兼容性

`package.json` 里的 `engines.dsh`（`>=0.2.1-rc.2 <0.4.0-0`）是唯一的兼容性声明，Harness 直接读取它。声明之后再写 DSH `peerDependencies` 会被忽略，请勿重复添加。

本插件**不注册任何 `systemPrompt` 段**，不依赖任何 `@deepseek-ai/*` 包，也只硬依赖 `connection` 一个服务——这是它能独立装卸的原因。

## 开发

```bash
npm run test:host        # Host 半部，不需要装依赖
npm install && npm test  # 完整测试：Host + Client（jsdom + React）
```

Host 测试拿真 `index.js` 跑在最小 stub cordis 上下文上，验证其在没有 `systemPrompt` 时的激活与全部路由行为；Client 测试通过 stub `window.__ModuleLoader__` 加真 React 渲染 `client.js`。

改动约定看 [AGENTS.md](AGENTS.md)，术语看 [GLOSSARY.md](GLOSSARY.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。
