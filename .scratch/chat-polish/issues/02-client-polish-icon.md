# 工单02：Client 侧 AI 润色图标（input.right 挂载）

Status: resolved
Effort: chat-polish
Spec: `.scratch/chat-polish/spec.md`

## 要做什么

在 client.js 新增 AI 润色图标组件，注册进 `conversation.input.right`
插槽，点击后调用工单01的 polish 路由并把结果写回输入框。

## 需求

1. 注册：`ctx.slots.inject('conversation.input.right', ...)`，组件通过
   标准插槽 props 拿 `useInput`、`inputActions`；需要的服务按
   uiSession 插槽供给链声明（slots、locale，缺什么补什么）。
2. 图标：内联 SVG 魔法棒加火花，尺寸与底栏既有图标（14px 级）一致，
   用 CSS 变量 `--dsw-alias-*` 上色，不 import shipped 包。
3. 出现时机：`useInput((s) => s.draft)` 非空（trim 后仍有字符）才渲染。
4. 点击流程：
   - 快照当前 draft；> 8000 字符（与 client 现有字符计数同口径）弹
     「内容太长」提示（notify error），不调路由。
   - POST `/api/dsh-prompt-editor.polish`，body `{ text: draft }`，带
     AbortController。
   - 进行中：图标转圈（SVG 旋转动画），再点一次 = abort 取消。
   - 成功：若 `draft === 快照`，`inputActions.setDraft(结果)`；否则丢弃
     结果并 notify 提示「内容已修改，已放弃润色结果」。
   - 失败：图标恢复，notify error 中文消息；输入框不动。
5. 撤回（依赖工单04的 Ctrl+Z 验证结论）：若 Ctrl+Z 撤不回，在润色图标
   左边渲染一个撤回图标，点击 `setDraft(快照)` 还原；它在用户手动改输
   入、再点润色或发送后消失。若 Ctrl+Z 可撤回则完全不加。本票先把撤回
   图标做成可独立开关的组件分支。
6. 文案：locale 词典加 zh/en 条目（悬停「AI 润色」/ "AI polish" 等），
   沿用现有 register/bind 方式。
7. 发送时机清理：组件卸载时 abort 在途请求。

## 边界

- 不动 Settings 页既有 AI 修改弹窗的任何代码。
- 不做过程块、不做模型选择器。

## 验收

- [ ] 图标按出现时机渲染，点击后按上述状态机流转
- [ ] 现有 Settings 页功能不受影响
