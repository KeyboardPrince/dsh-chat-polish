# Spec: 润色模型选择（polish-model）

Status: resolved
Effort: polish-model

> 2026-11-22 落地，提交 `7567b50`。设计经访谈定稿（Q1–Q17），实现拆给三个
> 子代理（主机 / 客户端 / 文档），本文件是决策存档。

## 问题

润色模型原来跟随会话的选择器。用户要给润色单独指定模型（省钱、固定质量、
不陪深度思考模型跑），但本插件刻意「不留任何设置」——加设置是破例，
范围必须钉死。

## 决策（访谈定稿）

- 只加一个全局设置 `polishModel`，只出现在插件详情页（`plugins.bundle.config`
  槽，描述与「包含的组件」之间），下拉 + 保存按钮。默认「跟随对话模型
  （默认）」，老行为逐字不变。
- 保存才生效；改下拉只是草稿。第一项固定「跟随对话模型（默认）」，可随时退回。
- 专选模型时思考档位恒「自动」：档位 id 是模型的私产，不跨模型搬运
  （与 `.scratch/research/automatic-polish-tier-routing.md` 的结论一致：
  思考强度和润色层是两个维度）。
- 失败照旧报错、草稿不动，永不静默换模型。专选模型失效 → `model-unavailable`。
- 失效模型不进下拉，选中态显示「已失效，请重新选择」，重选 + 保存即愈。
- 模型列表拉不下来时控件照常显示：「跟随对话模型」+「重新加载列表」就地重试。
- 反馈就地：按钮短暂「已保存」，失败一行红字；无 toast、无「当前生效」行。
- 下拉全量枚举、按 provider 分组，条目「提供商名 / 模型名」。

## 工程取舍

- 持久化：Config schema `polishModel`（volatile）落 profile 的 `cordis.patch.yml`；
  settings 表单投影关闭，设置只在详情页露头。
- 通道：新增 `.catalog` / `.config` 两条 fetch 路由，与 `.polish` 同款；
  不赌动态客户端半能碰 `remote.session`。
- 裁决在主机半：设了就点名用专选模型（档位自动），没设走老逻辑。

## 遗留（两处已知妥协）

- Config 声明手写协议（禁 `@deepseek-ai/*` import 所致），DSH 升级时最可能
  脱钩，`npm run test:host` 兜底报警。
- 下拉自绘（宿主组件不外借），锚定逻辑简化，长列表手感待真机检验。

## 测试

55 绿（host 36 + client 19）。picker 用例见 `test/host-selftest.mjs`（7 个）
与 `test/client-selftest.mjs`（5 个）。
