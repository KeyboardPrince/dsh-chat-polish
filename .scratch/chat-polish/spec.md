# AI 润色（chat polish）

Status: resolved
Effort: chat-polish

> **现状（2026-10-28 核对，2026-11-05 补）**：正文的两条结论已被后续工作推翻，实现方式看代码。
> ①「宿主读会话投影拿当前模型」不成立——宿主看不到请求来自哪个 Session，改为客户端
> 在请求体里带 `selection{provider,model,effort}`。②润色结果不再用 `setDraft` 整体替换，
> 改走 `insertText(text, 全 span)` 以保留一次撤销，失败才回退 `setDraft`。
> ③决策 1「归属：加进 dsh-prompt-editor，不拆新包」已被推翻——该功能已拆成独立包
> `@local/dsh-chat-polish`，路由与状态路径随包名改为 `dsh-chat-polish.*` 和
> `$DSH_HOME/dsh-chat-polish/settings.json`。
> 正文保留当时的判断，不改写。

## 背景

用户在聊天输入框打完草稿后，经常是口语、缺主语、需求没说全。这个 effort
给输入框底栏加一个「AI 润色」图标：点一下，用**当前会话右下角选中的模型
和思考档位**把草稿润色成一段完整清楚的输入，替换回输入框。

明确不做的事：

- 不做「生成过程」过程块（设置页 AI 修改有，这里按用户要求不要）。
- 不做模型/档位选择器：跟随右下角当前选择，没有额外 UI。
- 不做弹窗、不做 diff 对比：结果直接替换输入框原文。

## 与设置页「AI 修改」的关系

同一插件里的两个独立功能，共享 Host 侧的模型调用形状（hints、effort
校验、空输出 fallback），但路由、指令、上限、UI 全部独立：

| | AI 修改（已有） | AI 润色（本 effort） |
|---|---|---|
| 位置 | 设置 → 提示词页弹窗 | 聊天输入框底栏 |
| 模型来源 | 弹窗内选择器（可换） | 当前会话 modelSelection 投影 |
| 结果去向 | 弹窗内 diff，点应用才落 | 直接 setDraft 替换输入框 |
| 过程可见 | 过程块（可展开） | 仅图标转圈 |
| 上限 | 20000 字符 | 8000 字符 |

## 决策记录（用户已确认）

1. 归属：加进当前插件 dsh-prompt-editor，不拆新包。
2. 名称：**AI 润色**。悬停提示即「AI 润色」。
3. 图标：SVG 魔法棒加火花，自绘。
4. 挂载点：`conversation.input.right`（模型选择器左边；用户 2026-10-26
   确认「右边」是笔误，实际要左边）。list 插槽，无遮蔽风险。
5. 出现时机：输入框有文字才渲染；空则整个图标不出现（不置灰、不占位）。
6. 点击后表现：仅图标自身转圈（loading 态），无过程块、无其它 UI 变化。
7. 结果去向：`inputActions.setDraft(优化结果)` 直接替换原文。
8. 失败表现：图标恢复 + composer 内建 `notify('error', 中文消息)`，输入
   框不动。
9. 生成中编辑冲突：点击时快照原文；结果回来时若 `draft !== 快照`，丢弃
   结果并提示，不覆盖用户新打的字。
10. 重复点击：转圈中再点 = 取消（abort 链到上游 llm.stream）。
11. 模型与档位：Host 读 `sessionProjections.stateOf(session,
    'modelSelection')`；档位缺省按「自动」规则（模型能关思考就关，同设置
    页语义：显式档位完全替换自动值）。
12. 超长：草稿 > 8000 字符（Unicode code points，同 characterCount 口径）
    时点图标弹「内容太长」提示，不调模型。
13. 撤回：先验证程序化 setDraft 后 Ctrl+Z 能否撤回；不能则在润色图标左
    边加一个撤回图标，保留到下次动手（手动改输入/再点润色/发送）为止。
14. 无会话（首页 Hero 输入框）：`conversation.input.right` 在无 session
    时不渲染，图标自然不出现，无需特判。
15. 流式与否：客户端只转圈不展示过程，Host 路由倾向一次 JSON 响应（非
    NDJSON），实现时若复用流式管线更顺则允许，但客户端不消费 delta。

## 技术事实（已核实，出处见调研记录）

- 插槽：`conversation.input.right`，list/session，props `{}`，渲染于
  InputBar（dsh-client-ui-conversation client.js:19263）。
- 草稿读：slot 组件标准 prop `useInput((s) => s.draft)`。
- 草稿写：标准 prop `inputActions`（shell.actions，client.js:19910），
  `setDraft(text)` 整体替换（方法表 client.js:14941-14967）。
- 提示条：`conversation.input.for(actx).notify(level, text)`（:15392），
  error 级显示为 composer 卡片 toast。
- 模型真相：host 侧 `sessionProjections.stateOf(session,
  'modelSelection')` → `{ lastUsed, next }`，每项
  `{ provider, model, reasoningEffort? }`（dsh-api-session-controller
  index.js:2173-2189、:277-279）。
- client 调不到 llm.stream（Remote 面只有 list*），必须走 Host fetch 路由。
- slot 注册/通知需要 inject `['slots', 'locale', 'uiSession']`（uiSession
  提供 useInput/inputActions/notify 等标准 props 与 conversation.for）。
- 现插件 client.js 只依赖模块表 `react`；新图标同样只用 react + 内联 SVG，
  不引 shipped 包（AGENTS.md 约束）。

## 验收标准

- [ ] 有文字时图标出现，空时不出现
- [ ] 点击→转圈→结果替换输入框原文
- [ ] 模型/档位与右下角当前选择一致（换模型后润色走新模型）
- [ ] 失败给中文短提示，输入框不动
- [ ] 生成中改字→结果被丢弃并有提示
- [ ] 转圈中再点→取消，图标恢复
- [ ] >8000 字符点图标→「内容太长」提示，不调模型
- [ ] host/client 测试全绿（沿用现有 stub 接缝）
- [ ] Ctrl+Z 行为已验证并按结论处理撤回图标
