#!/usr/bin/env node
/**
 * 润色三档验证 runner。真实 `index.js` + 真提示词块 + 真模型网关，
 * 不开 GUI、不开开发者工具。子命令：
 *
 *   node test/eval-tier.mjs offline                        # 0 网络离线确定性基准
 *   node test/eval-tier.mjs run [flags]                    # 打真模型，落 .scratch/tier-eval/results.jsonl
 *     --model=<id>           gateway model id (default auto/deepseek-v4.1-flash)
 *     --effort-mode=model    read reasoning_levels from gateway /v1/models (default;
 *                            recorded as an approximation, not DSH resolveModelInfo)
 *                            off|default are synthetic A/B overrides
 *     --model-info-file=<p>  JSON snapshot to use as resolveModelInfo (takes precedence;
 *                            e.g. dump DSH resolveModelInfo('magpie', model) to it)
 *     --corpus=default|blind --reps=3 --concurrency=4 --limit=N --ids=a,b
 *     --use-cache            send bypassCache:false (default bypasses LRU for timing)
 *     --out=<path>           write records + <out>.meta.json somewhere other than results.jsonl
 *   node test/eval-tier.mjs check [--results=path] [--report=path]   # 机械判卷
 *   node test/eval-tier.mjs judge [--results=path] [--judge-out=path] # 裁判模型判软指标
 *
 * HTTP 层不在本轮测试范围（test/host-selftest.mjs 已钉死），
 * 本床只把假模型换成 profile 自己的网关，其余全是真代码。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as host from '../index.js'

const { apply, polishClassifyPrompt, fastClassifyDraft, polishBlocks } = host

const GATEWAY_BASE = 'http://127.0.0.1:3425/v1'
const GATEWAY = `${GATEWAY_BASE}/chat/completions`
const PROVIDER = 'magpie'
const ARGV = process.argv.slice(3)
const MODEL = argValue('model', 'auto/deepseek-v4.1-flash')
const REPEATS = 3
const CONCURRENCY = 4
const DIR = fileURLToPath(new URL('../.scratch/tier-eval/', import.meta.url))
const jobStore = new AsyncLocalStorage()

function argValue(name, fallback = undefined) {
  const prefix = `--${name}=`
  const flag = ARGV.find((arg) => arg.startsWith(prefix))
  return flag === undefined ? fallback : flag.slice(prefix.length)
}

function hasFlag(name) {
  return ARGV.includes(`--${name}`)
}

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
  if (!flag) return 'model'
  const mode = flag.slice('--effort-mode='.length)
  if (mode !== 'model' && mode !== 'off' && mode !== 'default') {
    throw new Error(`invalid --effort-mode: ${mode} (expected model|off|default)`)
  }
  return mode
}

/**
 * Ask the gateway what reasoning levels the model actually declares, matching
 * the shape of the Harness `resolveModelInfo()` result the plugin consumes.
 * Without this the test bed fabricated "off" (or nothing), so it never
 * exercised the same reasoningEffort decision production makes for this model.
 */
async function loadGatewayModelInfo(model) {
  const res = await fetch(`${GATEWAY_BASE}/models`, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error(`gateway /models ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const data = await res.json()
  const entry = (data.data ?? []).find((item) => item?.id === model)
  if (!entry) throw new Error(`gateway /models does not list ${model}; pass --effort-mode=default for a synthetic baseline`)
  const levels = Array.isArray(entry.reasoning_levels)
    ? entry.reasoning_levels
    : (entry.supported_reasoning_levels ?? []).map((item) => item?.effort).filter((id) => typeof id === 'string')
  // Gateway-level approximation only: record it as such. It intentionally does
  // not invent defaultEffort/defaultMaxTokens the way an earlier draft did;
  // DSH's profile-backed resolveModelInfo is the production source of truth.
  const info = {}
  if (levels.length > 0) info.reasoning = { efforts: levels.map((id) => ({ id })) }
  return info
}

let runModelInfo = { defaultMaxTokens: 100000 }
let modelInfoSource = 'synthetic:default'
const EFFORT_MODE = parseEffortMode(ARGV)
const MODEL_INFO_FILE = argValue('model-info-file')

/** 真模型的 llm 面：流式调用 OpenAI 兼容网关，采集首字延迟、思考字符与缓存命中。 */
function realModel() {
  return {
    llm: {
      async *stream(options) {
        const callT0 = Date.now()
        const isClassify = options.system === polishClassifyPrompt()
        const sys = String(options.system ?? '')
        const telemetry = jobStore.getStore()
        const attempt = {
          kind: isClassify ? 'classify' : 'polish',
          effort: options.reasoningEffort ?? null,
          maxTokens: options.maxTokens ?? null,
          ms: 0,
          headersMs: 0,
          firstChunkMs: 0,
          firstReasoningMs: 0,
          firstTextMs: 0,
          promptTokens: 0,
          cachedTokens: 0,
          completionTokens: 0,
          reasoningTokens: 0,
          outputChars: 0,
          reasoningChars: 0,
          chunks: 0,
          finishReason: null,
          responseMode: null,
        }
        if (telemetry) {
          telemetry.llmCalls += 1
          if (telemetry.attempts.length === 0) {
            telemetry.reasoningEffortRequested = attempt.effort
            telemetry.maxTokensRequested = attempt.maxTokens
          }
          telemetry.systemChars = sys.length
          if (isClassify) {
            telemetry.hasClassify = true
          } else {
            if (sys.includes('Single-pass layer selection')) telemetry.hasAutoRoute = true
            else telemetry.hasLayerSpecific = true
            telemetry.clarifyGated = sys.includes('Missing core intent')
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
        if (telemetry) telemetry.userChars = messages.filter((m) => m.role !== 'system').reduce((sum, m) => sum + m.content.length, 0)
        let firstTokenRecorded = false
        let firstReasoningRecorded = false
        const recordFirstToken = () => {
          if (firstTokenRecorded) return
          firstTokenRecorded = true
          const now = Date.now() - callT0
          if (attempt.firstTextMs === 0) attempt.firstTextMs = now
          if (telemetry && !isClassify && telemetry.ttftMs === 0) telemetry.ttftMs = now
        }
        const recordFirstReasoning = () => {
          if (firstReasoningRecorded) return
          firstReasoningRecorded = true
          const now = Date.now() - callT0
          if (attempt.firstReasoningMs === 0) attempt.firstReasoningMs = now
          if (telemetry && !isClassify && telemetry.firstReasoningMs === 0) telemetry.firstReasoningMs = now
        }
        const addUsage = (usage) => {
          if (!usage) return
          const prompt = usage.prompt_tokens ?? usage.inputTokens ?? 0
          const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.cacheReadTokens ?? 0
          const cacheWrite = usage.prompt_tokens_details?.cache_creation_tokens ?? usage.cacheWriteTokens ?? 0
          const completion = usage.completion_tokens ?? usage.outputTokens ?? 0
          const reasoning = usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoningTokens ?? 0
          attempt.promptTokens += prompt
          attempt.cachedTokens += cached
          attempt.cacheWriteTokens = (attempt.cacheWriteTokens ?? 0) + cacheWrite
          attempt.completionTokens += completion
          attempt.reasoningTokens += reasoning
          if (telemetry) {
            telemetry.promptTokens += prompt
            telemetry.cachedTokens += cached
            telemetry.cacheWriteTokens = (telemetry.cacheWriteTokens ?? 0) + cacheWrite
            telemetry.completionTokens += completion
            telemetry.reasoningTokens += reasoning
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
          attempt.headersMs = Date.now() - callT0
          const isSse = contentType.includes('text/event-stream') && Boolean(res.body)
          attempt.responseMode = isSse ? 'sse' : 'json'
          if (isSse) {
            const reader = res.body.getReader()
            const decoder = new TextDecoder()
            let buf = ''
            while (true) {
              const { value, done } = await reader.read()
              if (done) break
              if (attempt.firstChunkMs === 0) attempt.firstChunkMs = Date.now() - callT0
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
                attempt.chunks += 1
                if (chunk.usage) {
                  addUsage(chunk.usage)
                  yield {
                    type: 'usage',
                    usage: {
                      inputTokens: chunk.usage.prompt_tokens ?? 0,
                      outputTokens: chunk.usage.completion_tokens ?? 0,
                      cacheReadTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
                      cacheWriteTokens: chunk.usage.prompt_tokens_details?.cache_creation_tokens ?? 0,
                      reasoningTokens: chunk.usage.completion_tokens_details?.reasoning_tokens ?? 0,
                    },
                  }
                }
                const choice = chunk.choices?.[0]
                const delta = choice?.delta
                const reasoningPiece = delta?.reasoning_content ?? delta?.reasoning ?? ''
                if (typeof reasoningPiece === 'string' && reasoningPiece.length > 0) {
                  recordFirstReasoning()
                  attempt.reasoningChars += reasoningPiece.length
                  if (telemetry) telemetry.reasoningChars += reasoningPiece.length
                  yield { type: 'reasoning-delta', index: 0, text: reasoningPiece }
                }
                const textPiece = delta?.content ?? ''
                if (typeof textPiece === 'string' && textPiece.length > 0) {
                  recordFirstToken()
                  if (!isClassify) {
                    attempt.outputChars += textPiece.length
                    if (telemetry) telemetry.outputChars += textPiece.length
                  }
                  yield { type: 'text-delta', index: 0, text: textPiece }
                }
                if (choice?.finish_reason) {
                  attempt.finishReason = choice.finish_reason
                  if (telemetry) telemetry.finishReason = choice.finish_reason
                  yield {
                    type: 'finish',
                    reason: { kind: choice.finish_reason === 'length' ? 'max-tokens' : choice.finish_reason },
                  }
                }
              }
            }
          } else {
            const data = await res.json()
            attempt.firstChunkMs = Date.now() - callT0
            addUsage(data.usage)
            if (data.choices?.[0]?.finish_reason) {
              attempt.finishReason = data.choices[0].finish_reason
              if (telemetry) telemetry.finishReason = data.choices[0].finish_reason
            }
            const msg = data.choices?.[0]?.message
            const reasoning = msg?.reasoning_content ?? msg?.reasoning ?? ''
            if (typeof reasoning === 'string' && reasoning.length > 0) {
              recordFirstReasoning()
              attempt.reasoningChars += reasoning.length
              if (telemetry) telemetry.reasoningChars += reasoning.length
              yield { type: 'reasoning-delta', index: 0, text: reasoning }
            }
            const content = msg?.content ?? ''
            if (content.length > 0) {
              recordFirstToken()
              if (!isClassify) {
                attempt.outputChars += content.length
                if (telemetry) telemetry.outputChars += content.length
              }
            }
            yield { type: 'text-delta', index: 0, text: content }
          }
        } finally {
          const callMs = Date.now() - callT0
          attempt.ms = callMs
          if (telemetry) {
            telemetry.attempts.push(attempt)
            telemetry.modelMs += callMs
            telemetry.callMs = callMs
            if (isClassify) telemetry.step1Ms += callMs
            else telemetry.step2Ms += callMs
          }
        }
      },
      async resolveModelInfo() {
        return runModelInfo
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
async function boot(routingMode = 'single-pass') {
  const routes = []
  const model = realModel()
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

const readLines = (filePath) =>
  readFileSync(filePath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))

/** Whether the draft is nothing but extracted pasted blocks (no prose to polish). */
function isPasteOnlyDraft(text) {
  const { text: masked, blocks } = host.extractPastedBlocks(text)
  if (blocks.length === 0) return false
  let stripped = masked
  for (const block of blocks) stripped = stripped.split(block.token).join('')
  return stripped.trim() === ''
}

function resolvePath(telemetry, ok, pasteOnly) {
  if (telemetry.llmCalls === 0) return ok ? (pasteOnly ? 'paste-only' : 'cache-hit') : 'error'
  if (telemetry.hasClassify) return 'two-step'
  if (telemetry.hasAutoRoute) return 'single-pass'
  if (telemetry.hasLayerSpecific) return 'fast-route'
  return 'unknown'
}

async function run() {
  const routingMode = parseRoutingFlag(ARGV)
  const reps = Number(argValue('reps', REPEATS))
  const concurrency = Number(argValue('concurrency', CONCURRENCY))
  const limitRaw = argValue('limit')
  const limit = limitRaw === undefined ? Infinity : Number(limitRaw)
  const ids = argValue('ids') === undefined
    ? null
    : new Set(String(argValue('ids')).split(',').map((id) => id.trim()).filter(Boolean))
  const useCache = hasFlag('use-cache')
  const outPath = argValue('out', DIR + 'results.jsonl')
  if (!Number.isInteger(reps) || reps < 1) throw new Error(`invalid --reps: ${reps}`)
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error(`invalid --concurrency: ${concurrency}`)
  if (!(limit === Infinity || (Number.isInteger(limit) && limit >= 0))) throw new Error(`invalid --limit: ${limitRaw}`)

  if (MODEL_INFO_FILE !== undefined) {
    runModelInfo = JSON.parse(readFileSync(MODEL_INFO_FILE, 'utf8'))
    modelInfoSource = `file:${MODEL_INFO_FILE}`
  } else if (EFFORT_MODE === 'model') {
    runModelInfo = await loadGatewayModelInfo(MODEL)
    modelInfoSource = 'gateway /v1/models reasoning_levels (approximation; not DSH resolveModelInfo)'
  } else if (EFFORT_MODE === 'off') {
    runModelInfo = {
      reasoning: { efforts: [{ id: 'off' }, { id: 'high' }], defaultEffort: 'high' },
      defaultMaxTokens: 100000,
    }
    modelInfoSource = 'synthetic:off'
  } else {
    runModelInfo = { defaultMaxTokens: 100000 }
    modelInfoSource = 'synthetic:default'
  }

  let drafts = CORPUS.drafts
  if (ids !== null) {
    const known = new Set(drafts.map((d) => d.id))
    const missing = [...ids].filter((id) => !known.has(id))
    if (missing.length > 0) throw new Error(`unknown draft id(s): ${missing.join(', ')}`)
    drafts = drafts.filter((d) => ids.has(d.id))
  }
  drafts = drafts.slice(0, limit)
  if (drafts.length === 0) throw new Error('no drafts selected')

  const runMeta = {
    schemaVersion: 2,
    timestamp: new Date().toISOString(),
    model: MODEL,
    effortMode: EFFORT_MODE,
    modelInfoSource,
    modelInfo: runModelInfo,
    routingMode,
    corpus: CORPUS_NAME,
    reps,
    concurrency,
    limit: limit === Infinity ? null : limit,
    ids: ids === null ? null : [...ids],
    useCache,
  }
  writeFileSync(outPath, '')
  writeFileSync(`${outPath}.meta.json`, JSON.stringify(runMeta, null, 2))
  const polish = await boot(routingMode)
  console.log(`model=${MODEL} effortMode=${EFFORT_MODE} source=${modelInfoSource} info=${JSON.stringify(runModelInfo)} useCache=${useCache} drafts=${drafts.length}`)

  const jobs = []
  for (const d of drafts) {
    const pasteOnly = isPasteOnlyDraft(d.text)
    for (let rep = 1; rep <= reps; rep++) jobs.push({ d, rep, pasteOnly })
  }
  let done = 0
  const allRecords = []
  async function one({ d, rep, pasteOnly }) {
    const telemetry = {
      llmCalls: 0,
      ttftMs: 0,
      firstReasoningMs: 0,
      step1Ms: 0,
      step2Ms: 0,
      modelMs: 0,
      callMs: 0,
      reasoningChars: 0,
      outputChars: 0,
      promptTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      reasoningEffortRequested: null,
      maxTokensRequested: null,
      finishReason: null,
      fastPath: false,
      layerSource: null,
      clarifyGated: false,
      systemChars: 0,
      userChars: 0,
      hasClassify: false,
      hasAutoRoute: false,
      hasLayerSpecific: false,
      attempts: [],
    }
    await jobStore.run(telemetry, async () => {
      const t0 = Date.now()
      let record
      const buildBase = (ms, ok, extra) => {
        const layerSource = resolvePath(telemetry, ok, pasteOnly)
        telemetry.layerSource = layerSource
        telemetry.fastPath = layerSource === 'fast-route'
        return {
          id: d.id,
          cat: d.cat,
          expect: d.expect,
          rep,
          ms,
          schemaVersion: 2,
          corpus: CORPUS_NAME,
          routingMode,
          model: MODEL,
          effortMode: EFFORT_MODE,
          modelInfoSource,
          pasteOnly,
          nonModelResidualMs: ms - telemetry.modelMs,
          ...telemetry,
          ...extra,
        }
      }
      try {
        const res = await postPolish(polish, {
          text: d.text,
          selection: { provider: PROVIDER, model: MODEL },
          bypassCache: !useCache,
        })
        const body = await res.json()
        const ms = Date.now() - t0
        record = body.ok
          ? { ...buildBase(ms, true, {}), status: 'ok', text: body.text }
          : { ...buildBase(ms, false, {}), status: 'error', code: body.code, message: body.message }
      } catch (error) {
        record = {
          ...buildBase(Date.now() - t0, false, {}),
          status: 'crash',
          message: String(error?.message ?? error),
        }
      }
      allRecords.push(record)
      appendFileSync(outPath, JSON.stringify(record) + '\n')
      done += 1
      if (done <= 3 || done % 10 === 0) {
        process.stdout.write(`[${done}/${jobs.length}] ${d.id}#${rep} ${record.status}${record.code ? ':' + record.code : ''}\n`)
      }
    })
  }
  const queue = [...jobs]
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (queue.length) await one(queue.shift())
    }),
  )
  const times = allRecords.map((r) => r.ms).sort((a, b) => a - b)
  const pctOf = (arr, p) => arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * p))] ?? 0
  const avg = (arr) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0)
  const avgOf = (key, source = allRecords) => avg(source.map((r) => r[key] ?? 0))
  const ok = allRecords.filter((r) => r.status === 'ok')
  const attempted = allRecords.filter((r) => r.llmCalls > 0)
  const failedAttempts = attempted.filter((r) => r.status !== 'ok')
  const modelCalls = ok.filter((r) => r.llmCalls > 0)
  const timeouts = allRecords.filter((r) => r.code === 'timeout').length
  const zeroCall = allRecords.filter((r) => r.llmCalls === 0)
  const modelTimes = modelCalls.map((r) => r.ms).sort((a, b) => a - b)
  const attemptedTimes = attempted.map((r) => r.ms).sort((a, b) => a - b)
  const paths = {}
  for (const r of allRecords) paths[r.layerSource ?? 'unknown'] = (paths[r.layerSource ?? 'unknown'] ?? 0) + 1
  const avgCalls = allRecords.length
    ? (allRecords.reduce((a, r) => a + r.llmCalls, 0) / allRecords.length).toFixed(2)
    : '0.00'
  const attempts = modelCalls.flatMap((r) => r.attempts ?? [])
  const efforts = [...new Set(attempts.map((a) => String(a.effort)))]
  console.log(`done: ${jobs.length} records -> ${outPath}`)
  console.log(
    `summary: ok=${ok.length}/${allRecords.length} p50=${pctOf(times, 0.5)}ms avg=${avg(times)}ms p95=${pctOf(times, 0.95)}ms timeout=${((timeouts / Math.max(1, allRecords.length)) * 100).toFixed(1)}% avgCalls=${avgCalls} zeroCall=${zeroCall.length} ok=${zeroCall.filter((r) => r.status === 'ok').length} (pasteOnly=${zeroCall.filter((r) => r.layerSource === 'paste-only').length} cacheHit=${zeroCall.filter((r) => r.layerSource === 'cache-hit').length}) paths=${JSON.stringify(paths)}`,
  )
  console.log(
    `modelAttempts: n=${attempted.length} failed=${failedAttempts.length} p50=${pctOf(attemptedTimes, 0.5)}ms p95=${pctOf(attemptedTimes, 0.95)}ms | okCalls n=${modelCalls.length} p50=${pctOf(modelTimes, 0.5)}ms avg=${avg(modelTimes)}ms p95=${pctOf(modelTimes, 0.95)}ms firstTextAvg=${avgOf('ttftMs', modelCalls)}ms modelMsAvg=${avgOf('modelMs', modelCalls)}ms nonModelResidualAvg=${avgOf('nonModelResidualMs', modelCalls)}ms firstReasoningAvg=${avgOf('firstReasoningMs', modelCalls)}ms`,
  )
  const totalPromptTokens = modelCalls.reduce((s, r) => s + (r.promptTokens ?? 0), 0)
  const totalCachedTokens = modelCalls.reduce((s, r) => s + (r.cachedTokens ?? 0), 0)
  const totalCompletionTokens = modelCalls.reduce((s, r) => s + (r.completionTokens ?? 0), 0)
  const totalReasoningTokens = modelCalls.reduce((s, r) => s + (r.reasoningTokens ?? 0), 0)
  const cacheHitRate = totalPromptTokens > 0 ? ((totalCachedTokens / totalPromptTokens) * 100).toFixed(1) : '0.0'
  const reasoningPct = totalCompletionTokens > 0 ? ((totalReasoningTokens / totalCompletionTokens) * 100).toFixed(1) : '0.0'
  console.log(
    `tokens: promptAvg=${avgOf('promptTokens', modelCalls)} cachedAvg=${avgOf('cachedTokens', modelCalls)} cacheWriteAvg=${avgOf('cacheWriteTokens', modelCalls)} completionAvg=${avgOf('completionTokens', modelCalls)} reasoningAvg=${avgOf('reasoningTokens', modelCalls)} cacheHitRate=${cacheHitRate}% reasoningPct=${reasoningPct}% effortSent=[${efforts.join(',')}]`,
  )
}
function loadCorpusByName(name) {
  const filename = name === 'blind' ? 'blind-drafts.json' : 'drafts.json'
  return JSON.parse(readFileSync(DIR + filename, 'utf8')).drafts
}

function check() {
  const resultsPath = argValue('results', DIR + 'results.jsonl')
  const reportPath = argValue('report', DIR + 'check-report.md')
  const results = readLines(resultsPath)
  if (results.length === 0) throw new Error(`empty results file: ${resultsPath}`)
  const corpusName = results[0]?.corpus ?? CORPUS_NAME
  const byId = new Map(loadCorpusByName(corpusName).map((d) => [d.id, d]))
  const flags = []
  const s = { total: results.length, ok: 0, error: 0, cacheHitSkipped: 0, tierName: 0, pasteBroken: 0, factLost: 0, ellipsis: 0, clarifyMiss: 0, clarifyExtra: 0, shortOut: 0 }
  for (const r of results) {
    if (r.layerSource === 'cache-hit') {
      s.cacheHitSkipped++
      continue
    }
    const d = byId.get(r.id)
    if (!d) {
      s.error++
      flags.push({ id: r.id, rep: r.rep, why: `未知草稿 id（corpus=${corpusName}）` })
      continue
    }
    if (r.status !== 'ok') {
      s.error++
      flags.push({ id: r.id, rep: r.rep, why: `路由 ${r.status} ${r.code ?? r.message ?? ''}` })
      continue
    }
    s.ok++
    const text = r.text ?? ''
    const bad = []
    if (/保守档|标准档|扩写档|档位名|^\s*(?:\[\s*[CSE]\s*\]|\*{0,2}(?:CONSERVATIVE|STANDARD|EXPAND)\*{0,2}\s*[:：])/im.test(text)) { s.tierName++; bad.push('档位名泄漏') }
    for (const p of d.pasted ?? []) {
      if (!text.includes(p)) { s.pasteBroken++; bad.push('粘贴块被改') }
    }
    for (const f of d.facts ?? []) {
      if (!text.includes(f)) { s.factLost++; bad.push(`事实丢失:${f}`) }
    }
    if (/…|\.\.\./.test(text) && !/…|\.\.\./.test(d.text)) { s.ellipsis++; bad.push('省略号占位') }
    if (text.length < d.text.length * 0.6) { s.shortOut++; bad.push('输出异常短') }
    const tail = text.trim().split('\n').map((line) => line.trim()).filter(Boolean).slice(-4).join('\n')
    const hasClarify = /先(确认|问|对齐)|动手前|开始前|确认.{0,16}(再|后)(开始|动手|执行)|before (you )?(start|starting)|clarify/i.test(tail)
    if (d.clarify === true && !hasClarify) { s.clarifyMiss++; bad.push('缺澄清行') }
    if (d.clarify === false && hasClarify) { s.clarifyExtra++; bad.push('多出澄清行') }
    if (bad.length) flags.push({ id: r.id, rep: r.rep, why: bad.join('；'), out: text.slice(0, 160) })
  }
  const lines = [
    '# 机械判卷', '', `输入 ${resultsPath}（corpus=${corpusName}）`, `总调用 ${s.total}，路由成功 ${s.ok}，失败 ${s.error}，缓存命中跳过 ${s.cacheHitSkipped}`, '',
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
  writeFileSync(reportPath, lines.join('\n') + '\n')
  console.log(`check: ${flags.length} flagged -> ${reportPath}`)
}

const TIER_RULES = {
  conservative: '保守档：只重组措辞、语序、语法、指代，不得新增任何要求、事实、句子或前提。',
  standard: '标准档：可补「输出形式」，不得新增健壮性要求（边界情况、错误处理、验证步骤），不得编造具体值。',
  expand: '扩写档：可补通用质量要求和验收标准，但不得新增动作（对数据或运行环境动手的具体步骤，用户明确要求的除外），不得替用户决定具体值（文件名、路径、数字、库名）。',
}

async function judge() {
  const resultsPath = argValue('results', DIR + 'results.jsonl')
  const judgePath = argValue('judge-out', DIR + 'judge.jsonl')
  const all = readLines(resultsPath)
  if (all.length === 0) throw new Error(`empty results file: ${resultsPath}`)
  const corpusName = all[0]?.corpus ?? CORPUS_NAME
  const byId = new Map(loadCorpusByName(corpusName).map((d) => [d.id, d]))
  writeFileSync(judgePath, '')
  const results = all.filter((r) => r.status === 'ok' && r.layerSource !== 'cache-hit')
  let done = 0
  const queue = [...results]
  async function one(r) {
    const d = byId.get(r.id)
    if (!d) {
      appendFileSync(judgePath, JSON.stringify({ id: r.id, rep: r.rep, judgeError: `unknown draft id for corpus ${corpusName}` }) + '\n')
      done += 1
      return
    }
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
        signal: AbortSignal.timeout(120000),
      })
      if (!res.ok) throw new Error(`judge gateway ${res.status}: ${(await res.text()).slice(0, 200)}`)
      const data = await res.json()
      const raw = data.choices?.[0]?.message?.content ?? ''
      if (!raw.trim()) throw new Error('judge returned empty content')
      const verdict = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1))
      appendFileSync(judgePath, JSON.stringify({ id: r.id, rep: r.rep, expect: d.expect, ...verdict }) + '\n')
    } catch (error) {
      appendFileSync(judgePath, JSON.stringify({ id: r.id, rep: r.rep, expect: d.expect, judgeError: String(error?.message ?? error) }) + '\n')
    }
    done += 1
    process.stdout.write(`[judge ${done}/${results.length}] ${r.id}#${r.rep}\n`)
  }
  const judgeConcurrency = Number(argValue('concurrency', CONCURRENCY))
  if (!Number.isInteger(judgeConcurrency) || judgeConcurrency < 1) throw new Error(`invalid --concurrency: ${judgeConcurrency}`)
  await Promise.all(
    Array.from({ length: judgeConcurrency }, async () => {
      while (queue.length) await one(queue.shift())
    }),
  )
  console.log(`done: ${results.length} verdicts -> ${judgePath}`)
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
