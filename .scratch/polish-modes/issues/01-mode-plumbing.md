# 工单01：三档接口打通（宿主侧档位解析 + 提示词按档拼装 + 状态持久化）

Status: resolved
Effort: polish-modes
Spec: `.scratch/polish-modes/spec.md`

## 要做什么

让宿主侧的润色路由能按档位走不同的提示词，并让档位可以存进设置文件。这一票
做完，手改设置文件里的 `polishMode` 就能改变润色行为，不需要客户端改动、也
不需要界面控件。

## 需求

1. 新增档位标识 `auto`（默认）/ `conservative`（A 档）/ `expand`（B 档）。
2. 设置文件的 state 增加 `polishMode` 字段；读取时非法值（缺失、拼错、类型
   不对）一律归一为 `auto`，不能让坏值让润色失效。
3. 状态路由 `GET` 的 `state` 里带上 `polishMode`；`POST` 接受可选的
   `polishMode` 并持久化；请求里没有这个字段时**保留已存的值**，否则旧版
   设置页保存提示词会把档位冲掉。
4. 润色路由 `POST` 的 body 接受可选的 `mode`（请求级覆盖）与可选的
   `attachments`（布尔）；非法 `mode` 回 400（沿用现有错误码风格），非法
   `attachments` 类型同样回 400。
5. 档位解析顺序：请求体 `mode` → 设置文件 `polishMode` → `auto`。
6. 提示词拆成块并按档拼装：这一票先建立拼装函数与三档各自的专属块（三档的
   文本此时都还只是占位级别的差异：`auto` 含分派块、`conservative` 含
   「只理结构」块、`expand` 含「可补通用要求但仍禁具体事实」块），共用核心块
   沿用现有的润色规则文本。
7. 现有拒收网 `polishChatWrapper`、输入上限 `MAX_POLISH_CHARS`、输出上限、
   模型与思考档位语义全部不变。

## 验收标准

- [ ] 不传 `mode` 且文件里没存过档位时，走 `auto`。
- [ ] 文件里存了 `expand`、请求不传 `mode` 时，走 `expand`。
- [ ] 请求传 `mode: 'conservative'` 时，即使文件里存的是 `expand` 也走
      `conservative`。
- [ ] `mode: 'aggressive'` 回 400，且不调用模型。
- [ ] 文件里写着 `polishMode: "whatever"` 时，读到的是 `auto`。
- [ ] `GET state` 返回 `polishMode`；`POST state` 带 `polishMode` 时被持久化；
      `POST state` 不带它时保留旧值。
- [ ] 三个档位交给模型的系统提示词互不相同，且各自包含自己的档位规则。
- [ ] 既有润色测试与拒收网测试全部仍然通过。
