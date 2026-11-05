# 工单04：安装、真机验证与 Ctrl+Z 结论

Status: resolved
Effort: chat-polish
Spec: `.scratch/chat-polish/spec.md`

> **现状（2026-10-28 核对）**：进展记录里描述的对话框形态（模型与档位在对话框内、左模型
> 右档位）已过期——面板重设计后两者都搬到了设置页的全局提示词页签，对话框只显示将用的
> 模型名。安装验证（symlink 已生效）那部分仍然成立。

## 要做什么

把带 AI 润色的 bundle 安装进当前 profile，在真实 GUI 里验证验收标准，
并对 Ctrl+Z 下结论。

## 进展记录（2026-10-26）

1. ✅ 版本 bump 到 1.3.0（engines.dsh 未动：没有 DSH 契约变更）。
2. ✅ 安装：profile 里 `@local/dsh-prompt-editor` 是指向工作区的
   symlink（2026-10-02 起如此），remove_bundle 报的 EPERM 出在 pnpm 动
   另一个包 `dsh-our-free-model` 时，与本插件无关；四个交付文件
   （index.js/client.js/package.json/cordis.patch.yml）经 diff 确认与
   工作区一致，patch 条目 enabled，1.3.0 已生效。
3. ✅ 路由注册（服务器侧）：`POST /api/dsh-prompt-editor.polish` 与既有
   `.state` 路由一样返回 401（Host/Origin 栅栏先于路由表，无会话 cookie
   的 curl 一律 401），证明路由挂在同一张表上、被 web 栈正常接住。
4. ✅ README 增补「AI 润色 in the chat composer」一节；GLOSSARY.md 加
   「AI 润色 / Polish」「草稿 / Draft」条目。
5. ❌→✅ 首次真机验证失败（图标不出现），已定位并修复（1.3.1）：
   - 根因：`slots.inject` 的回调经 cordis effect 执行，**不接收任何参数**；
     首版写成 `(scope) => …` 并在注册的 `inject(sessionId)` 里读
     `scope.conversation`。渲染时 `scope` 为 undefined → TypeError →
     渲染器 `SlotErrorBoundary` 捕获并让该条目「让位」（abdicate）→
     图标消失、composer 其余部分正常，因此只有图标消失这一个症状。
   - 单测没抓住的原因：client-selftest 的 slots 桩写成了
     `inject(name, factory) { factory(this) }`，把假 scope 传给了回调，
     与真机契约不符；已改为 `factory()` 并补了 notify 路由断言。
   - 修复：回调改为无参；notify 改走 conversation 服务（root 单例）的
     `input.shell(sessionId).notify(level, text)`，即按会话 ID 寻址的
     shell 门面。不走 QueueDock 的 `sessions.scope(sessionId)` 路线：
     动态（profile）插件半部跑在 client 守卫后面，守卫拒绝任何返回
     cordis Context 的服务调用，拿不到会话作用域 ctx。
   - 佐证来源（asar 0.2.1-rc.3）：cordis src/fiber.ts effect 签名无参；
     dsh-client-ui-renderer `runInject`/`SlotErrorBoundary`/abdicate；
     dsh-cordis-client-runner `guardedService.denyContext`；
     dsh-client-ui-conversation `InputHub.shell(id)` 与 QueueDock 对照。
6. ❌→✅ 第二次真机验证：图标出现，但润色请求被拒（toast「这次润色请求被
   拒绝了」＝ body.code 'bad-request'）。根因：`useProjection('modelSelection')`
   交付的是投影**视图** `{lastUsed, next}`（内层才是
   `{provider, model, reasoningEffort?}`），组件没解包就把视图当选择项发，
   请求体成 `"selection":{}`，host 按半对 400。修：组件按真机消费方
   （conversation 15819 行）解包 `next ?? lastUsed`；测试桩改为真实视图形状
   并补「next 优先」用例（1.3.2）。
7. ✅ 设置页 AI 修改对话框按用户描述改成两段式：生成模型一行，左模型、
   右思考档位（模型不报档位时右侧不渲染、模型选择器占满整行），档位
   恒显值（含自动），回退提示仍在行外（1.3.2）。
8. ❌→✅ 第三次真机验证：Ctrl+Z 能撤回但结果错——撤回后丢尾部（原输入
   「…写个测试」只剩「…写个」）。根因：`DraftEditor.setDraft` 带标签
   `history-merge`（conversation 14686-14696 行，文档注明「merged into
   history so a seed is not an undoable step of its own」——为种子设计），
   润色替换被并入用户最后一次打字的历史步；一次 Ctrl+Z 把打字和润色
   一起撤，落在打字中途。修（1.3.3）：应用改走 action face 的
   `captureInsertion()` + `insertText(text, 全草稿 span)`，底层
   `insertAsyncText` 带 `paste` 标签（14725-14779 行：「its own history
   boundary」「one independent undo operation」）——一次 Ctrl+Z 精确还原
   润色前全文；span 无法映射或 rev 过期时回退 setDraft。撤回箭头同步改
   走该路径。测试桩按真机语义伪造两条应用路径，补「span 拒绝时回退」
   用例。注意：paste 标签行为依据 harness 源码注释与标签语义（asar
   0.2.1-rc.3），真机 Ctrl+Z 端到端仍需用户确认。
9. ⬜ 带会话的真机端到端（图标渲染、转圈、替换、取消、失败提示、换模型
   生效）：需要浏览器里的登录会话，agent 无法自带；留给用户在 GUI 刷新
   页面后按验收清单勾一遍。
10. ⬜ Ctrl+Z 复验：一次 Ctrl+Z 应回到润色前全文；若确认好用，用户可决定
    是否去掉撤回图标（撤回图标仍保留为单击入口）。
11. ✅ 经 grilling 三问定案的五项 UI 调整（1.3.4）：两枚图标统一为 composer
    同款 28×28 圆形底色按钮（`--dsw-specific-selector`、悬停
    `--dsw-alias-interactive-bg-hover-solid`、图标色 label-primary、间距
    4px）——对齐、等宽、加背景三问一并成立；转圈改 SMIL `animateTransform`
    （0.8s/圈，无全局样式注入，卸载即停）；「已取消润色。」等信息级通知
    残留的修复走用户选的定时器方案：composer 通知条自身无定时器无关闭
    按钮（InputBar 19165 行只渲染文本），插件在 notify 后 2.5s 置
    `shell.notices.set(null)`（shell 公开字段，带防御），seq 守卫保证
    只清自己发的通知，不碰 composer 机器发的。
12. ⚠️ 实施中发现并修复的自伤：hover 用的 `useState` 一度放在「空草稿
    提前 return」之后——发送清空草稿的那次渲染钩子数骤减，React 抛
    「Rendered fewer hooks」，错误边界让位后图标永久消失。已把钩子上移，
    并补「清空→隐藏→再输入→回归」回归测试（红→绿双向验证过）。
13. ❌→✅ 五项 UI 调整首验的两处修正（1.3.5）：
    - 底色时机理解偏了：用户要的是「悬停才亮」，不是常驻底色。改回默认
      transparent + 图标 label-secondary，悬停才上
      `--dsw-specific-selector` 底色并把图标提到 label-primary。
    - 转圈偏位：`animateTransform` 原是 `<svg>` 的直接子元素，SMIL 以其
      **父元素**为动画目标——转的是整个 svg，支点 (8,8) 被解析到按钮的
      坐标系（28px 格子）而非 viewBox，弧环甩出座位。修：动画移入
      `<circle>` 内部，支点回到 viewBox 中心。测试断言
      `spin.parentElement.tagName === 'circle'` 锁死挂载位置。
14. ❌→✅ 悬停串亮（1.3.6）：两枚按钮共用一个 `hovered` 状态，但样式判断
    只查「非空」没比对键名——悬停撤回箭头时魔法棒一起亮。修：样式改按
    键比对（`chipStyle(key)`），补「两枚同屏时只亮被悬停的那枚」用例。
15. ❌→✅ 审阅面板整篇红绿（1.3.7）：用户问是模型还是提示词的问题。取证：
    审阅面板是纯前端行级 diff（行尾归一化 + LCS），如实显示差异；磁盘上
    实际保存的提示词（2625 字 63 行）中，截图红行的大量内容（「取货」
    「真实世界可见」「10. 混合命令执行」「12.」等）0 命中——模型编造了
    不存在的内容；绿色行大量以「…」结尾——模型把未改动段落做了摘要
    省略而非逐字照抄。判定：主因是所选模型（qoder/qfmodel）对
    「原样照抄全文」的遵循度差；次因是我们的系统提示词只说「尽量贴近
    原文」，没禁止省略。修：EDIT_SYSTEM_PROMPT 与 POLISH_SYSTEM_PROMPT
    各加硬约束行（逐字复制每行、禁止省略号/摘要占位、禁止编造内容；
    润色侧要求完整输出每个句子）。130 测试全绿。残留风险：弱模型仍可能
    违反——若复验仍整篇红绿，换强模型（对话框里明确选一个）再试，或
    考虑加「改动行数超阈值时告警」的前端防线（未实施，先观察）。
16. ❌→✅ 润色返回聊天腔（1.3.8）：润色结果竟是「润色版：/更简洁的版本：」
    两个候选加「需要我再调整吗？」，整段灌进输入框——另一个失败方向：
    模型把润色当聊天请求回答房间而不是干活的活。修两层：
    - POLISH_SYSTEM_PROMPT 加硬约束：只返回一个版本、禁止版本标签/对比/
      解释改动/元话语、禁止反问与「可以再调」式收尾、禁止自带 markdown
      包裹（保留草稿原有的）。
    - 代码防线 `polishChatWrapper(original, polished)`：检测结果以版本
      标签开头、整体是草稿原本没有的引用块/分隔线壳、或以「需要我再调整
      吗」式收尾——三类命中即拒收（502 model-output），不让包裹文本进
      输入框。判定刻意收窄：草稿本身合法的引用、提问、省略号不误伤
      （有放行用例锁住）。修复中自踩一坑：宿主半部调了只存在于 client
      半部的 splitLines 致 500，已改本地拆分。
    - 用截图真实失败样本冒烟：命中「版本标签」判定；正常润色放行。
17. ❌→✅ AI 修改通道同款失败（1.3.9）：「加一条回答风格」的结果带开场白
    「修改后的完整提示词如下，改动集中在…」、给每行私自加「＋」列表符、
    且改了总则第 3 条/自主干活第 6 条/说话风格第 1 条等未要求的行。
    修两层：
    - EDIT_SYSTEM_PROMPT 加硬约束：输出以改写后提示词首行开始、禁止
      开场白/收尾语/再调整邀约、禁止添加原文没有的列表符与编号、只改
      要求改的内容（改未触碰的行算违规）。
    - 代码防线 `editChatWrapper(original, rewritten)`：开场白命中（首行
      含「完整提示词/如下」等且不是原文行）、整篇被私自加列表符（≥8 行
      且新列表符占比 >90% 而原文 <50%）、结果比原文长 50% 以上（>400 字
      时）——三类命中即 error 帧（model-output），不进审阅面板。判定
      收窄：真实提示词的微改放行（有忠实微改放行用例）。
    - 顺带确认：用户前一轮「只有一条绿色新增」的微改是机制正常态。
18. ⬜ 五项 UI 调整的真机复验（用户刷新后）：对齐、等宽、转圈居中、通知
    2.5s 自动消失、默认素净+悬停亮起+互不串亮。

## 真机清单（用户勾选）

- [ ] 图标出现在模型选择器左边；空输入框时不出现
- [ ] 点击后仅图标转圈；结果替换输入框原文
- [ ] 换右下角模型后再润色，走的是新模型
- [ ] 失败路径图标恢复 + 中文提示
- [ ] 转圈中再点可取消
- [ ] 超长文本（>8000 字符）点击给「内容太长」提示
- [ ] Ctrl+Z 行为有结论：可撤回→可去撤回图标；不可→验证撤回图标出现/还原/消失时机

## 验收

- [x] 版本 bump、安装、路由注册（服务器侧）有结论
- [ ] 真机清单每条有结论（用户勾选）
- [ ] Ctrl+Z 有明确结论并落实撤回图标开关（用户勾选）
- [x] README 与 GLOSSARY 更新
