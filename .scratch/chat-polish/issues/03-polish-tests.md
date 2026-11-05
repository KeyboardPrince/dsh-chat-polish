# 工单03：polish 功能的 host/client 测试

Status: resolved
Effort: chat-polish
Spec: `.scratch/chat-polish/spec.md`

## 要做什么

给工单01/02 的实现补测试，沿用现有 stub 接缝。

## 需求

host-selftest.mjs：

1. polish 路由：成功路径（fakeModel 返回文本，断言请求里的
   provider/model/system 来自会话投影）。
2. 会话投影带 reasoningEffort 时透传；不带时走自动规则（能关就关）。
3. 投影服务不可用 → 回退 agentDefaultModel；两者都没有 → 明确错误码。
4. 空文本 / 超 8000 字符 → 400。
5. 模型空输出 → fallback 重试路径生效。
6. 中途 abort → 不写响应、上游 signal 被 abort。

client-selftest.mjs：

7. 图标在 draft 空时不渲染、有字时渲染。
8. 点击后转圈；fake fetch 返回 `{ ok: true, text }` 后 draft 被替换。
9. 生成中 draft 变化 → 结果丢弃 + 提示出现。
10. 转圈中再点 → fetch 被 abort。
11. 失败响应 → 图标恢复 + 错误提示；draft 不变。

## 边界

- 只测能证伪的行为；不复述实现的测试不写。

## 验收

- [ ] `npm test` 全绿（devDeps 在位时含 client 套件）
