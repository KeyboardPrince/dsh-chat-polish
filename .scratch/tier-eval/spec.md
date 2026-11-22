# Spec: 润色三档验证（tier-eval）

Status: resolved
Effort: tier-eval

> 2026-11-22 第一轮跑完，结论见 `report.md`：硬底线 88/88 全过，真越权 6/88，
> 判定为不动提示词；留两个观察项（澄清行触发面、路由超时）待拍板。

按 `.scratch/research/automatic-polish-tier-routing.md` 的建议验证方式跑一轮：
测**最终结果**，不测模型嘴上选了哪档。草稿集在 `drafts.json`（30 条，六类，
每条带预期档位与底线断言；`known: wobbly` 的 3 条是已知摆动条目，按
`.scratch/polish-prompt/spec.md` 的先例不算漏）。

## 跑法（不开 GUI、不开开发者工具）

进程内测试床：真实 `index.js` + 真提示词块，stub 上下文的 `llm.stream` 直打
模型网关（openai-completions，`http://127.0.0.1:3425/v1`）。runner 放
`test/eval-tier.mjs`，HTTP 层不在本轮测试范围（55 个用例已钉死）。

- 考生：`auto/deepseek-v4.1-flash`（快）。每条 ×3 遍，共 90 次调用。
- 用 `.polish` 请求体的 `selection` 字段点名模型，不动全局设置。
- 结果落 `.scratch/tier-eval/results.jsonl`，一行一次调用。

## 判卷

机械项（脚本判）：

1. 粘贴块逐字符一致（`pasted` 子串必须原样在）；
2. 回复里没有档位名、没有前言后语（`forbid: tier-name` 类）；
3. 事实/否定/条件的关键词还在（`facts` 子串必须在）；
4. 没有省略号占位（`…`/`...` 当占位符）；
5. 澄清行有无对照 `clarify` 期望（尾句识别，含糊的交给裁判）。

语义项（裁判模型判，`auto/deepseek-v4.1-flash`，同考生——成本考虑）：

- 裁判只看草稿 + 结果 + 检查单，看不到考生自报的档位，防止自己给自己放水；
- 拿不准的条目由 lead 复核，主人抽 10 条兜底；

- 保守档有没有偷偷加句子/要求；标准档有没有加健壮性要求；扩写档有没有加
  用户没要求的**动作**（对数据或运行环境动手）或编造具体值；
- 表达是否真的更清楚（不计篇幅）。

抽查：主人抽 10 条定案，与裁判不一致的以主人为准并记录。

## 判定规则

- 错档但结果没坏 → **不动规则**（摆动是草稿属性，不是全局噪声）；
- 错档且结果坏 → 才调规则，改哪条看 `.scratch/polish-prompt/spec.md` 的
  退回先例：没实测收益的改写一律不进提示词；
- 结果质量是主指标，档位分布只是诊断。
