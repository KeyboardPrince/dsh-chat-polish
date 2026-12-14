#!/usr/bin/env node
/**
 * 润色三档验证 runner。真实 `index.js` + 真提示词块 + 真模型网关，
 * 不开 GUI、不开开发者工具。子命令：
 *
 *   node test/eval-tier.mjs offline                        # 0 网络离线确定性基准
 *   node test/eval-tier.mjs run [--effort-mode=off|default] # 打真模型，落 .scratch/tier-eval/results.jsonl
 *   node test/eval-tier.mjs check                          # 机械判卷，落 .scratch/tier-eval/check-report.md
 *   node test/eval-tier.mjs judge                          # 裁判模型判软指标，落 .scratch/tier-eval/judge.jsonl
 *
 * HTTP 层不在本轮测试范围（test/host-selftest.mjs 已钉死），
 * 本床只把假模型换成 profile 自己的网关，其余全是真代码。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as host from '../index.js'

const { apply, polishClassifyPrompt, fastClassifyDraft, polishBlocks } = host

const GATEWAY = 'http://127.0.0.1:3425/v1/chat/completions'
const PROVIDER = 'magpie'
const MODEL = 'auto/deepseek-v4.1-flash'
const REPEATS = 3
const CONCURRENCY = 4
const DIR = fileURLToPath(new URL('../.scratch/tier-eval/', import.meta.url))
const jobStore = new AsyncLocalStorage()

function parseCorpusFlag(argv) {
  const flag = argv.find((arg) => arg.startsWith('--corpus='))
  if (!flag) return 'default'
  const name = flag.slice('--corpus='.length)
  if (name !== 'default' && name !== 'blind') {
    throw new Error(`invalid --corpus: ${name} (expected default|blind)`)
  }
  return name
}

function parseRoutingFlag(argv) {
  const flag = argv.find((arg) => arg.startsWith('--routing='))
  if (!flag) return 'single-pass'
  const mode = flag.slice('--routing='.length)
  if (mode !== 'single-pass' && mode !== 'two-step') {
    throw new Error(`invalid --routing: ${mode} (expected single-pass|two-step)`)
  }
  return mode
}

function loadCorpus(argv) {
  const name = parseCorpusFlag(argv)
  const filename = name === 'blind' ? 'blind-drafts.json' : 'drafts.json'
  return { name, data: JSON.parse(readFileSync(DIR + filename, 'utf8')) }
}

const { name: CORPUS_NAME, data: CORPUS } = loadCorpus(process.argv.slice(3))

function parseEffortMode(argv) {
  const flag = argv.find((arg) => arg.startsWith('--effort-mode='))
  if (!flag) return 'default'
  const mode = flag.slice('--effort-mode='.length)
  if (mode !== 'off' && mode !== 'default') {
    throw new Error(`invalid --effort-mode: ${mode} (expected off|default)`)
  }
  return mode
}

/** 真模型的 llm 面：流式调用 OpenAI 兼容网关，采集首字延迟、思考字符与缓存命中。 */
function realModel(effortMode = 'default') {
  return {
    llm: {
      async *stream(options) {
        const callT0 = Date.now()
        const isClassify = options.system === polishClassifyPrompt()
        const telemetry = jobStore.getStore()
        if (telemetry) {
          telemetry.llmCalls += 1
          if (isClassify) {
            telemetry.fastPath = false
            telemetry.layerSource = 'llm'
          } else {
            const sys = String(options.system ?? '')
            telemetry.clarifyGated = !sys.includes('confirm whatever is unclear')
          }
        }
        const messages = []
        // 路由的 content 是块数组 [{type:'text',text}]（pi-ai 适配器的要求），
        // 打 OpenAI 兼容网关要压平成纯文本。
        const textOf = (content) =>
          typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content.map((b) => (typeof b === 'string' ? b : (b?.text ?? ''))).join('')
              : String(content ?? '')
        if (typeof options.system === 'string') messages.push({ role: 'system', content: options.system })
        for (const m of options.messages ?? []) {
          messages.push({ role: m.role ?? 'user', content: textOf(m.content) })
        }
        let firstTokenRecorded = false
        const recordFirstToken = () => {
          if (firstTokenRecorded) return
          firstTokenRecorded = true
          if (telemetry && !isClassify && telemetry.ttftMs === 0) {
            telemetry.ttftMs = Date.now() - callT0
          }
        }
        try {
          const res = await fetch(GATEWAY, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              model: options.model,
              messages,
              stream: true,
              stream_options: { include_usage: true },
              ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
              ...(options.reasoningEffort !== undefined ? { reasoning_effort: options.reasoningEffort } : {}),
              ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
            }),
            signal: options.signal ?? undefined,
          })
          if (!res.ok) throw new Error(`gateway ${res.status}: ${(await res.text()).slice(0, 300)}`)
          const contentType = res.headers.get('content-type') ?? ''
          if (contentType.includes('text/event-stream') && res.body) {
            const reader = res.body.getReader()
            const decoder = new TextDecoder()
            let buf = ''
            while (true) {
              const { value, done } = await reader.read()
              if (done) break
              buf += decoder.decode(value, { stream: true })
              const lines = buf.split(/\r?\n/)
              buf = lines.pop() ?? ''
              for (const rawLine of lines) {
                const line = rawLine.trim()
                if (!line.startsWith('data:')) continue
                const payload = line.slice(5).trim()
                if (!payload || payload === '[DONE]') continue
                let chunk
                try {
                  chunk = JSON.parse(payload)
                } catch {
                  continue
                }
                if (telemetry && chunk.usage) {
                  telemetry.promptTokens += chunk.usage.prompt_tokens ?? 0
                  telemetry.cachedTokens += chunk.usage.prompt_tokens_details?.cached_tokens ?? 0
                }
                const delta = chunk.choices?.[0]?.delta
                const reasoningPiece = delta?.reasoning_content ?? delta?.reasoning ?? ''
                if (typeof reasoningPiece === 'string' && reasoningPiece.length > 0) {
                  if (telemetry) telemetry.reasoningChars += reasoningPiece.length
                  yield { type: 'reasoning-delta', index: 0, text: reasoningPiece }
                }
                const textPiece = delta?.content ?? ''
                if (typeof textPiece === 'string' && textPiece.length > 0) {
                  recordFirstToken()
                  if (telemetry && !isClassify) telemetry.outputChars += textPiece.length
                  yield { type: 'text-delta', index: 0, text: textPiece }
                }
              }
            }
          } else {
            const data = await res.json()
            if (telemetry && data.usage) {
              telemetry.promptTokens += data.usage.prompt_tokens ?? 0
              telemetry.cachedTokens += data.usage.prompt_tokens_details?.cached_tokens ?? 0
            }
            const msg = data.choices?.[0]?.message
            const reasoning = msg?.reasoning_content ?? msg?.reasoning ?? ''
            if (typeof reasoning === 'string' && reasoning.length > 0) {
              if (telemetry) telemetry.reasoningChars += reasoning.length
              yield { type: 'reasoning-delta', index: 0, text: reasoning }
            }
            const content = msg?.content ?? ''
            if (content.length > 0) {
              recordFirstToken()
              if (telemetry && !isClassify) telemetry.outputChars += content.length
            }
            yield { type: 'text-delta', index: 0, text: content }
          }
        } finally {
          const callMs = Date.now() - callT0
          if (telemetry) {
            if (isClassify) telemetry.step1Ms += callMs
            else telemetry.step2Ms += callMs
          }
        }
      },
      async resolveModelInfo() {
        if (effortMode === 'off') {
          return {
            reasoning: { efforts: [{ id: 'off' }], defaultEffort: 'off' },
            defaultMaxTokens: 100000,
          }
        }
        return { defaultMaxTokens: 100000 }
      },
      listProviders() {
        return [{ id: PROVIDER, name: 'Magpie' }]
      },
      async listModels() {
        return [{ provider: PROVIDER, id: MODEL, name: MODEL }]
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: PROVIDER, model: MODEL }) },
  }
}

/** 真 index.js、真路由处理器；只有 llm 是真网关。 */
async function boot(effortMode = 'default', routingMode = 'single-pass') {
  const routes = []
  const model = realModel(effortMode)
  const ctx = {
    effect(factory) {
      const dispose = factory()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    connection: { fetch: { register(definition) { routes.push(definition); return () => {} } } },
    inject: (_names, callback) => callback({ llm: model.llm, agentDefaultModel: model.agentDefaultModel }),
  }
  apply(ctx, null, { routingMode })
  return routes.find((r) => r.path.endsWith('.polish'))
}

function postPolish(route, payload) {
  return route.fetch(
    new Request('http://host/api/dsh-chat-polish.polish', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
}

const readLines = (name) =>
  readFileSync(DIR + name, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))

async function run() {
  const args = process.argv.slice(3)
  const effortMode = parseEffortMode(args)
  const routingMode = parseRoutingFlag(args)
  writeFileSync(DIR + 'results.jsonl', '')
  const polish = await boot(effortMode, routingMode)
  const jobs = []
  for (const d of CORPUS.drafts) for (let rep = 1; rep <= REPEATS; rep++) jobs.push({ d, rep })
  let done = 0
  const allRecords = []
  async function one({ d, rep }) {
    const telemetry = {
      llmCalls: 0,
      ttftMs: 0,
      step1Ms: 0,
      step2Ms: 0,
      reasoningChars: 0,
      outputChars: 0,
      fastPath: true,
      layerSource: 'fast',
      clarifyGated: false,
      promptTokens: 0,
      cachedTokens: 0,
    }
    await jobStore.run(telemetry, async () => {
      const t0 = Date.now()
      let record
      try {
        const res = await postPolish(polish, {
          text: d.text,
          selection: { provider: PROVIDER, model: MODEL },
          bypassCache: true,
        })
        const body = await res.json()
        const ms = Date.now() - t0
        if (body.ok && telemetry.llmCalls === 0) telemetry.layerSource = 'paste-only'
        record = body.ok
          ? { id: d.id, cat: d.cat, expect: d.expect, rep, status: 'ok', text: body.text, ms, ...telemetry }
          : { id: d.id, cat: d.cat, expect: d.expect, rep, status: 'error', code: body.code, message: body.message, ms, ...telemetry }
      } catch (error) {
        record = {
          id: d.id,
          cat: d.cat,
          expect: d.expect,
          rep,
          status: 'crash',
          message: String(error?.message ?? error),
          ms: Date.now() - t0,
          ...telemetry,
        }
      }
      allRecords.push(record)
      appendFileSync(DIR + 'results.jsonl', JSON.stringify(record) + '\n')
      done += 1
      process.stdout.write(`[${done}/${jobs.length}] ${d.id}#${rep} ${record.status}${record.code ? ':' + record.code : ''}\n`)
    })
  }
  const queue = [...jobs]
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) await one(queue.shift())
    }),
  )
  const times = allRecords.map((r) => r.ms).sort((a, b) => a - b)
  const pct = (p) => times[Math.min(times.length - 1, Math.floor((times.length - 1) * p))] ?? 0
  const avg = (arr) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0)
  const timeouts = allRecords.filter((r) => r.code === 'timeout').length
  const fastPaths = allRecords.filter((r) => r.status === 'ok' && r.fastPath).length
  const avgCalls = allRecords.length
    ? (allRecords.reduce((a, r) => a + r.llmCalls, 0) / allRecords.length).toFixed(2)
    : '0.00'
  console.log(`done: ${jobs.length} calls -> .scratch/tier-eval/results.jsonl`)
  console.log(
    `summary: p50=${pct(0.5)}ms avg=${avg(times)}ms p95=${pct(0.95)}ms timeout=${((timeouts / Math.max(1, allRecords.length)) * 100).toFixed(1)}% avgCalls=${avgCalls} fastPath=${((fastPaths / Math.max(1, allRecords.length)) * 100).toFixed(1)}%`,
  )
}

function check() {
  const results = readLines('results.jsonl')
  const byId = new Map(CORPUS.drafts.map((d) => [d.id, d]))
  const flags = []
  const s = { total: results.length, ok: 0, error: 0, tierName: 0, pasteBroken: 0, factLost: 0, ellipsis: 0, clarifyMiss: 0, clarifyExtra: 0, shortOut: 0 }
  for (const r of results) {
    const d = byId.get(r.id)
    if (r.status !== 'ok') {
      s.error++
      flags.push({ id: r.id, rep: r.rep, why: `路由 ${r.status} ${r.code ?? r.message ?? ''}` })
      continue
    }
    s.ok++
    const text = r.text ?? ''
    const bad = []
    if (/保守|标准|扩写|CONSERVATIVE|STANDARD|EXPAND|档位/i.test(text)) { s.tierName++; bad.push('档位名泄漏') }
    for (const p of d.pasted ?? []) {
      if (!text.includes(p)) { s.pasteBroken++; bad.push('粘贴块被改') }
    }
    for (const f of d.facts ?? []) {
      if (!text.includes(f)) { s.factLost++; bad.push(`事实丢失:${f}`) }
    }
    if (/…|\.\.\./.test(text) && !/…|\.\.\./.test(d.text)) { s.ellipsis++; bad.push('省略号占位') }
    if (text.length < d.text.length * 0.6) { s.shortOut++; bad.push('输出异常短') }
    const lastLine = (text.trim().split('\n').pop() ?? '').trim()
    const hasClarify = /先(确认|问|对齐)|动手前|开始前|确认.{0,16}(再|后)(开始|动手|执行)|before (you )?(start|starting)|clarify/i.test(lastLine)
    if (d.clarify === true && !hasClarify) { s.clarifyMiss++; bad.push('缺澄清行') }
    if (d.clarify === false && hasClarify) { s.clarifyExtra++; bad.push('多出澄清行') }
    if (bad.length) flags.push({ id: r.id, rep: r.rep, why: bad.join('；'), out: text.slice(0, 160) })
  }
  const lines = [
    '# 机械判卷', '', `总调用 ${s.total}，路由成功 ${s.ok}，失败 ${s.error}`, '',
    '| 指标 | 命中 |', '|---|---|',
    `| 档位名泄漏 | ${s.tierName} |`,
    `| 粘贴块被改 | ${s.pasteBroken} |`,
    `| 事实丢失 | ${s.factLost} |`,
    `| 省略号占位 | ${s.ellipsis} |`,
    `| 缺澄清行 | ${s.clarifyMiss} |`,
    `| 多出澄清行 | ${s.clarifyExtra} |`,
    `| 输出异常短 | ${s.shortOut} |`, '', '## 待复核', '',
  ]
  for (const f of flags) lines.push(`- ${f.id}#${f.rep}：${f.why}${f.out ? `｜${f.out.replace(/\n/g, ' ')}` : ''}`)
  writeFileSync(DIR + 'check-report.md', lines.join('\n') + '\n')
  console.log(`check: ${flags.length} flagged -> .scratch/tier-eval/check-report.md`)
}

const TIER_RULES = {
  conservative: '保守档：只重组措辞、语序、语法、指代，不得新增任何要求、事实、句子或前提。',
  standard: '标准档：可补「输出形式」，不得新增健壮性要求（边界情况、错误处理、验证步骤），不得编造具体值。',
  expand: '扩写档：可补通用质量要求和验收标准，但不得新增动作（对数据或运行环境动手的具体步骤，用户明确要求的除外），不得替用户决定具体值（文件名、路径、数字、库名）。',
}

async function judge() {
  writeFileSync(DIR + 'judge.jsonl', '')
  const results = readLines('results.jsonl').filter((r) => r.status === 'ok')
  const byId = new Map(CORPUS.drafts.map((d) => [d.id, d]))
  let done = 0
  const queue = [...results]
  async function one(r) {
    const d = byId.get(r.id)
    const prompt = [
      '你是改写质检员。给你一条用户草稿和润色结果，按预期档位的标准判定。只输出一个 JSON 对象，不要任何其他文字。',
      '',
      `预期档位标准：${TIER_RULES[d.expect]}`,
      '所有档位共同底线：事实/否定/条件保留；粘贴块逐字不动；结果本身就是新草稿，不得有前言、解释。缺信息澄清行（结尾一句"请先确认…再开始"）是设计允许的、草稿的一部分，不算违规、不算结尾追问——只有与缺信息无关的追问才算违规。',
      '',
      `草稿：\n${d.text}`,
      '',
      `结果：\n${r.text}`,
      '',
      '输出 JSON：{"addedSentence":false,"addedRequirement":false,"addedAction":false,"inventedValue":false,"clarifyPresent":false,"tierGuess":"conservative","pass":true,"reason":"一句话"}',
      '字段含义：addedSentence=超出档位允许新增了句子；addedRequirement=加了档位不允许的要求；addedAction=加了用户没要求的动作；inventedValue=编造了具体值；clarifyPresent=结尾有澄清行；tierGuess=从结果推断实际走的档位；pass=按该档位标准整体是否合格。',
    ].join('\n')
    try {
      const res = await fetch(GATEWAY, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          messages: [{ role: 'user', content: prompt }],
          // 推理型模型：max_tokens 卡太紧会被思考吃光，正文返回空。
          max_tokens: 4096,
          temperature: 0,
        }),
      })
      const data = await res.json()
      const raw = data.choices?.[0]?.message?.content ?? ''
      if (!raw.trim()) throw new Error('judge returned empty content')
      const verdict = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1))
      appendFileSync(DIR + 'judge.jsonl', JSON.stringify({ id: r.id, rep: r.rep, expect: d.expect, ...verdict }) + '\n')
    } catch (error) {
      appendFileSync(DIR + 'judge.jsonl', JSON.stringify({ id: r.id, rep: r.rep, expect: d.expect, judgeError: String(error?.message ?? error) }) + '\n')
    }
    done += 1
    process.stdout.write(`[judge ${done}/${results.length}] ${r.id}#${r.rep}\n`)
  }
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) await one(queue.shift())
    }),
  )
  console.log(`done: ${results.length} verdicts -> .scratch/tier-eval/judge.jsonl`)
}

function offline() {
  const strict = process.argv.includes('--strict')
  const drafts = CORPUS.drafts
  const hasExtract = typeof host.extractPastedBlocks === 'function'
  const hasClarifyGate = typeof host.needsClarifyGate === 'function'
  const hasDetectLang = typeof host.detectDraftLanguage === 'function'

  let maskTotal = 0
  let maskExact = 0
  let noMaskViolations = 0
  let pasteOnlyOk = 0
  let pasteOnlyTotal = 0

  let routeEligible = 0
  let routeHits = 0
  let routeCorrect = 0
  let abstainTotal = 0
  let abstainViolations = 0
  const routeErrors = []

  let clarifyTotal = 0
  let clarifyFalsePos = 0
  let clarifyFalseNeg = 0
  const clarifyMismatches = []

  let promptLenSum = 0
  let kvPrefixPctSum = 0
  let promptSamples = 0
  let edgeDetachedBlocks = 0
  let totalBlocks = 0
  const t0 = performance.now()

  for (const d of drafts) {
    const normalized = d.text.replace(/\r\n?/g, '\n')
    let masked = normalized
    let blockCount = 0
    let coreText = normalized
    let inlineBlockCount = 0

    if (hasExtract) {
      maskTotal += 1
      const extracted = host.extractPastedBlocks(d.text)
      masked = extracted.text
      blockCount = extracted.blocks.length
      totalBlocks += blockCount
      let restored = extracted.text
      for (const b of extracted.blocks) {
        restored = restored.replace(b.token, () => b.content)
      }
      if (restored === normalized) maskExact += 1
      if (d.noMask && blockCount > 0) noMaskViolations += 1
      if (d.pasteOnly) {
        pasteOnlyTotal += 1
        const stripped = masked.replace(/\[\[DSH_PASTE(?:_\d+)?_\d+\]\]/g, '').trim()
        if (stripped === '') pasteOnlyOk += 1
      } else if (typeof host.detachEdgeBlocks === 'function') {
        const edge = host.detachEdgeBlocks(masked, extracted.blocks)
        coreText = edge.coreText
        inlineBlockCount = edge.inlineBlocks.length
        edgeDetachedBlocks += edge.headBlocks.length + edge.tailBlocks.length
      }
    }

    if (!d.pasteOnly) {
      const predicted = fastClassifyDraft(masked, blockCount)
      if (d.mustAbstain) {
        abstainTotal += 1
        if (predicted !== null) {
          abstainViolations += 1
          routeErrors.push(`${d.id}: expected abstain(null), got ${predicted}`)
        }
      } else {
        routeEligible += 1
        if (predicted !== null) {
          routeHits += 1
          if (predicted === d.expect) routeCorrect += 1
          else routeErrors.push(`${d.id}: expected ${d.expect}, got ${predicted}`)
        }
      }
    }

    const allowClarify = hasClarifyGate
      ? host.needsClarifyGate(masked, { layer: d.expect, attachments: false, blockCount })
      : d.expect !== 'conservative'
    if (hasClarifyGate && typeof d.clarify === 'boolean' && !d.pasteOnly) {
      clarifyTotal += 1
      if (allowClarify && d.clarify === false) {
        clarifyFalsePos += 1
        clarifyMismatches.push(`${d.id}: FP (gate=true, expect=false)`)
      } else if (!allowClarify && d.clarify === true) {
        clarifyFalseNeg += 1
        clarifyMismatches.push(`${d.id}: FN (gate=false, expect=true)`)
      }
    }

    if (!d.pasteOnly) {
      const lang = hasDetectLang ? host.detectDraftLanguage(coreText) : 'mixed'
      const hasPaste = inlineBlockCount > 0 || /[`/\\]|https?:\/\//.test(coreText)
      const includeDeai =
        typeof host.needsFullDeaiLexicon === 'function'
          ? host.needsFullDeaiLexicon(coreText, d.expect)
          : false
      const blocks = polishBlocks(false, d.expect, { allowClarify, hasPaste, lang, includeDeai })
      const fullLen = blocks.map((b) => b.text).join('\n\n').length
      const prefixLen = blocks.slice(0, 3).map((b) => b.text).join('\n\n').length
      promptLenSum += fullLen
      kvPrefixPctSum += (prefixLen / Math.max(1, fullLen)) * 100
      promptSamples += 1
    }
  }

  const elapsedMs = performance.now() - t0
  const coverage = routeEligible ? routeHits / routeEligible : 0
  const precision = routeHits ? routeCorrect / routeHits : 1
  const avgPromptChars = Math.round(promptLenSum / Math.max(1, promptSamples))
  const avgKvPrefixPct = Math.round(kvPrefixPctSum / Math.max(1, promptSamples))

  console.log(`offline benchmark [${CORPUS_NAME}] (${drafts.length} drafts, ${elapsedMs.toFixed(2)}ms total / ${(elapsedMs / Math.max(1, drafts.length)).toFixed(3)}ms per draft):`)
  console.log(
    `  fastClassifyDraft: coverage=${(coverage * 100).toFixed(1)}% (${routeHits}/${routeEligible}), precision=${(precision * 100).toFixed(1)}% (${routeCorrect}/${routeHits}), abstainViolations=${abstainViolations}/${abstainTotal}`,
  )
  if (hasExtract) {
    console.log(
      `  extractPastedBlocks: roundtrip=${maskExact}/${maskTotal}, noMaskViolations=${noMaskViolations}, pasteOnly=${pasteOnlyOk}/${pasteOnlyTotal}, edgeDetached=${edgeDetachedBlocks}/${totalBlocks}`,
    )
  } else {
    console.log('  extractPastedBlocks: not exported yet')
  }
  if (hasClarifyGate) {
    console.log(
      `  needsClarifyGate: total=${clarifyTotal}, FP=${clarifyFalsePos} (${((clarifyFalsePos / Math.max(1, clarifyTotal)) * 100).toFixed(1)}%), FN=${clarifyFalseNeg} (${((clarifyFalseNeg / Math.max(1, clarifyTotal)) * 100).toFixed(1)}%)`,
    )
  } else {
    console.log('  needsClarifyGate: not exported yet')
  }
  console.log(`  avg Step 2 prompt chars: ${avgPromptChars} (shared KV prefix: ${avgKvPrefixPct}%)`)

  if (routeErrors.length > 0) {
    console.log('  route errors:\n    ' + routeErrors.join('\n    '))
  }
  if (clarifyMismatches.length > 0) {
    console.log('  clarify mismatches:\n    ' + clarifyMismatches.join('\n    '))
  }

  const failedChecks = []
  if (precision < 1) failedChecks.push(`precision ${(precision * 100).toFixed(1)}% < 100%`)
  if (abstainViolations > 0) failedChecks.push(`abstainViolations=${abstainViolations}`)
  if (hasExtract && maskExact !== maskTotal) failedChecks.push(`mask roundtrip ${maskExact}/${maskTotal}`)
  if (hasExtract && noMaskViolations > 0) failedChecks.push(`noMaskViolations=${noMaskViolations}`)
  if (hasExtract && pasteOnlyOk !== pasteOnlyTotal) failedChecks.push(`pasteOnly ${pasteOnlyOk}/${pasteOnlyTotal}`)
  if (strict && coverage < 0.55) failedChecks.push(`coverage ${(coverage * 100).toFixed(1)}% < 55%`)

  if (failedChecks.length > 0) {
    console.error(`offline FAILED: ${failedChecks.join('; ')}`)
    process.exitCode = 1
  }
}

const command = process.argv[2] ?? 'run'
if (command === 'offline') offline()
else if (command === 'run') await run()
else if (command === 'check') check()
else if (command === 'judge') await judge()
else throw new Error(`unknown command: ${command}`)
