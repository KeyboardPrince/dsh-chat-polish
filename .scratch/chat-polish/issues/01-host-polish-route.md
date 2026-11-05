# 工单01：Host 侧 polish 路由（读当前会话模型并完成润色生成）

Status: resolved
Effort: chat-polish
Spec: `.scratch/chat-polish/spec.md`

## 要做什么

在 index.js 新增 `POST /api/dsh-prompt-editor.polish`，把输入框草稿交给
当前会话选中的模型润色，返回润色后的文本。

## 需求

1. 路由注册方式照抄 EDIT 路由（`ctx.connection.fetch.register`，
   requestBody 'buffered'）。
2. 请求体 `{ text: string }`；空文本或 > 8000 字符（characterCount 口径）
   回 400，错误码沿用 respond/failureOf 的既有映射风格。
3. 模型来源：优先读当前会话的 `sessionProjections.stateOf(session,
   'modelSelection')`（`next ?? lastUsed`，含 `reasoningEffort?`）；该服务
   不可用或无选中模型时，回退 `agentDefaultModel.currentSelection()`（与
   EDIT 路由同源）。请求体不接收 provider/model/effort override。
4. effort 语义：投影里带 `reasoningEffort` 就显式透传（先对
   resolveModelInfo 的 efforts 校验，不合法按缺省处理）；缺省走「自动」
   规则（模型列 off 档就传 off），同 EDIT 路由。
5. 生成：`llm.stream()` + 复用 EDIT 路由的空输出 fallback 形状（首调用
   空 → 重试一次，自动档丢 off、补 maxTokens）。system prompt 新写，指
   令方向：通用润色扩写（补全模糊表述、理顺语句、不改本意、保留原语
   言），只输出润色后文本、无围栏无解释。输出消毒复用
   sanitizeSuggestion。60s 超时，abort 链同 EDIT。
6. 响应：客户端不展示过程，直接一次 JSON `{ ok: true, text }`；错误
   `{ ok: false, code, message }` + 真实 HTTP 状态码（不流式）。
7. 「当前会话」怎么拿到：从请求头/ referer 里解不出会话就说明这个通道
   不可行，此时降级为「直接用 profile 默认模型」，并在工单评论里记录事
   实与决策。

## 边界

- 不改 EDIT/MODELS/STATE 三个既有路由的行为。
- 不写 client 代码（工单02）。
- 测试在工单03，本票先保证 host-selftest 既有用例不红。

## 验收

- [ ] polish 路由按上述语义工作（含模型回退路径）
- [ ] `npm run test:host` 全绿
