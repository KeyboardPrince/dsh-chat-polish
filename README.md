<p align="center">
  <img src="icon.svg" alt="dsh-chat-polish" width="80">
</p>

<p align="center">
  <strong>中文</strong> | <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/KeyboardPrince/dsh-chat-polish/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/KeyboardPrince/dsh-chat-polish?style=flat-square&color=eab308"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
</p>

# dsh-chat-polish

DeepSeek Harness 插件：**在聊天输入框里加一个星形按钮**。点一下，把你打的草稿改写成一条清楚、完整的消息，就地替换回输入框。

没有菜单，没有设置，不保存任何东西——用哪一档，由模型在同一次调用里自己判断。

## 它做什么

- **自己判断档位。** 一次点击把草稿发出去，模型先判断它是什么——一句问话、一段写给人的散文、还是一个任务——再按对应档位改写。判据是「结果要满足什么」，不是草稿有多短：问句、想要答案而不是要干活的请求走**保守**；普通任务走**标准**；带两个以上具体要求、或结果需要跑起来验证的任务走**扩写**。
  - **保守**只重组表达：补全指代、修语法，不加任何要求、事实或句子。
  - **标准**在保守的基础上可以点明输出形式——结果该长什么样、放在哪里——但不加任何健壮性要求：没有边界情况、没有错误处理、没有验证。
  - **扩写**可以补上一个合格工程师本来就会提的质量要求，也就是要求与验收标准；但不会补「会动数据或运行环境」的动作：过期日志、清写数据行、覆盖文件、改线上设置。
  - 任何一档都不编造具体值（文件名、版本号、路径、数字），也不替你做属于你的决定。
- **粘贴的东西一个字符都不动。** 代码、日志、堆栈、引用、路径、URL 原样保留，只改它周围的你自己的话。
- **去掉 AI 味。** 一份词表加几种句式（含糊的「不是 X 而是 Y」、三项排比、用破折号装悬念、客服式收尾、空话收尾……），取自 MIT 许可的 Humanizer-zh 技能。
- **缺信息就问。** 草稿少了任务跑不起来的东西时它不猜：在草稿末尾加一句，让助手先确认，而不是替你编一个前提。草稿带附件时这句不加——附件可能已经回答了。
- **输出前自检。** 三条断言：草稿里的事实、否定和条件是否都还在；回复里有没有草稿之外的内容；粘贴块是否逐字符一致。只修没过这三条的部分。

## 交互

- 草稿非空时才出现图标。
- 点一下开始润色；**再点一次取消**正在进行的调用。
- 结果**就地替换**草稿；旁边出现撤销箭头，把润色前的原文放回去，下一次编辑后失效。
- 请求进行中你改了草稿，结果不会覆盖它，而是变成一条提示。
- 超过 8000 字符的草稿直接拒绝并提示。
- 失败给一条错误提示，草稿保持原样。
- 模型和思考档位跟随会话的模型选择器；客户端没报告时用 profile 默认。

## 安装

包名是 `dsh-chat-polish`。**它还没发布到 npm**，所以插件市场里搜不到，现在按下面的本地方式装。

### 插件管理器（桌面版）

用插件管理器的本地安装入口（`install_bundle`），目标是本包所在的目录。桌面应用的 profile 归插件管理器管，CLI 不会去动它。

### 命令行（CLI 管辖的 profile）

对 `web`、`tui`、`headless` 或自定义 profile，装本地路径：

```console
dsh plugin --profile web add /path/to/dsh-chat-polish
```

`dsh plugin --profile <name> <args…>` 是 pnpm 的透传，所以 PATH 上需要有可用的 `pnpm`。

### 发布到 npm 之后

在插件市场里按包名 `dsh-chat-polish` 搜索安装，或者：

```console
dsh plugin --profile web add dsh-chat-polish
```

## 兼容性

`package.json` 里的 `engines.dsh`（`>=0.2.1-rc.2 <0.3.0-0`）是唯一的兼容性声明，Harness 直接读它。声明之后再写 DSH `peerDependencies` 会被忽略，所以不要加第二份。

本插件**不注册任何 system prompt 段**，也只硬依赖 `connection` 一个服务——这是它能独立装卸的原因。

## 开发

```bash
npm run test:host        # Host 半部，不需要装依赖
npm install && npm test  # 加上 Client 半部（jsdom + React）
```

Host 测试拿真 `index.js` 跑一个 stub cordis 上下文，并断言它能在一个**没有** `systemPrompt` 的上下文上激活。Client 测试用 stub `window.__ModuleLoader__` 加真 React 渲染真 `client.js`；没装 devDependencies 时它会**跳过**而不是失败。

改动约定看 `AGENTS.md`，术语看 `GLOSSARY.md`，提示词每一处改动背后的实测证据在 `.scratch/polish-prompt/`。

## 许可

MIT，见 `LICENSE`。
