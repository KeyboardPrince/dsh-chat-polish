# dsh-chat-polish

A single-context repository: one bundle, one idea — one click turns the chat
draft into a clearer version of itself, and the plugin owns exactly the two
settings that click has.

## Language

**AI 润色 / Polish**:
One click on the composer's magic-wand icon that rewrites the chat draft into a
clear, complete message and replaces the draft in place. The model and 思考档位
come from the session's model selection, not from a picker of its own.
_Avoid_: AI 修改（that is the prompt editor's rewrite）、优化输入、改写

**润色档位 / Polish mode**:
Which rule set the composer's magic-wand button applies: `auto`, `conservative`
or `expand`, stored in the settings file as `polishMode`. The control the user
touches is 润色模式; one setting's effect on a draft is a 档.
_Avoid_: 润色层、level、AI 修改（那是设置页的改写）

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
