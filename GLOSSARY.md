# dsh-chat-polish

A single-context repository: one bundle, one idea — one click turns the chat
draft into a clearer version of itself, and the plugin remembers nothing.

## Language

**AI 润色 / Polish**:
One click on the composer's sparkle icon that rewrites the chat draft into a
clear, complete message and replaces the draft in place. By default it follows
the session's model selection (or the optional `polishModel` configured on the
plugin's detail page), and always avoids thinking: it requests the model's own
no-thinking switch when advertised, otherwise sends no reasoning-effort field
(never a low/minimal thinking budget), instead of inheriting the conversation's
thinking effort.
_Avoid_: AI 修改（that is the prompt editor's rewrite）、优化输入、改写

**润色档 / Polish layer**:
How much a polish may add, in three steps: 保守 (`conservative`), 标准
(`standard`) and 扩写 (`expand`). Clear drafts are routed locally to a single
layer; ambiguous drafts self-select a layer via a single-pass `[C]`/`[S]`/`[E]`
prefix (stripped before landing), so the user never chooses and nothing is
remembered: there is no menu and no stored layer preference.
_Avoid_: 润色模式、选档、档位设置、level

**标准档 / Standard**:
The middle 档, between 保守 and 扩写: it restructures like 保守 and may also state
the output form (the format the result should take, where it goes), but adds none
of the robustness requirements 扩写 allows — no edge cases, error handling or
verification. Each layer has its own isolated rule block stacked behind the
shared KV-cache prefix (with a compact single-pass auto-route block for the
ambiguous tail).
_Avoid_: 中间档、默认档、标准层、润色层

**润色稿 / Polished draft**:
What the model returns for one click, before it replaces the draft. It is
transient: a draft edited mid-flight drops it, and an undo arrow is the only way
back once it lands.
_Avoid_: 修改稿（那是 prompt editor 的）、结果、输出

**撤销 / Undo**:
The one-step restore offered after a polish lands: it puts back exactly the text
the polish replaced and dies at the next edit of the draft.
_Avoid_: 回滚、恢复原样

**输入框 / Composer**:
The chat input at the bottom of the conversation, and its tool row. The
sparkle seat and its undo arrow sit in that row, left of the model selector.
_Avoid_: 聊天框、编辑框

**草稿 / Draft**:
The text currently sitting in the chat composer, whether typed or restored. The
polish icon reads it, replaces it, and restores it through 撤销; sending it
empties it.
_Avoid_: 提示词（that is the prompt editor's global text）、输入内容
