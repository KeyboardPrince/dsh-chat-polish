# dsh-chat-polish

A single-context repository: one bundle, one idea — one click turns the chat
draft into a clearer version of itself, and the plugin remembers exactly one
setting: the layer that click applies.

## Language

**AI 润色 / Polish**:
One click on the composer's magic-wand icon that rewrites the chat draft into a
clear, complete message and replaces the draft in place. The model and 思考档位
come from the session's model selection, not from a picker of its own.
_Avoid_: AI 修改（that is the prompt editor's rewrite）、优化输入、改写

**润色档位 / Polish mode**:
Which rule set the composer's magic-wand button applies: `auto`, `conservative`,
`standard` or `expand`, stored in the settings file as `polishMode`. The control
the user touches is the icon's menu (right click, the Menu key, or Shift+F10);
one setting's effect on a draft is a 档.
_Avoid_: 润色层、level、AI 修改（那是 prompt editor 的改写）

**标准档 / Standard**:
The middle 档 in the icon's menu, between 保守 and 扩写: it restructures like 保守
and may also state the output form (the format the result should take, where it
goes), but adds none of the robustness requirements 扩写 allows — no edge cases,
error handling or verification. The code calls each 档's prompt rule block a
*layer* (`LAYER: STANDARD`); that block implements the 档, it is not a synonym
for it.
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
magic-wand seat and its undo arrow sit in that row, left of the model selector.
_Avoid_: 聊天框、编辑框

**草稿 / Draft**:
The text currently sitting in the chat composer, whether typed or restored. The
polish icon reads it, replaces it, and restores it through 撤销; sending it
empties it.
_Avoid_: 提示词（that is the prompt editor's global text）、输入内容
