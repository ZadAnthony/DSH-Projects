/**
 * Zero-side-effect baseline observability export seam for Step 2 measurement.
 * When no sink is registered on `ctx.root`, all emit calls are a single WeakMap lookup no-op.
 * Registered sinks are isolated in try/catch and never interfere with runtime execution.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { TurnEndReason } from '@deepseek-ai/dsh-session'
import type { ProjectUsageMetric } from './model/schema.ts'

export interface ProjectBotJobAttribution {
  readonly kind: 'memory-bot' | 'session-manager'
  readonly batchId?: string
  readonly attemptId?: string
}

export interface ProjectRequestTokenBreakdown {
  readonly system: number
  readonly tools: number
  readonly memoryIndex: number
  readonly overview: number
  readonly sessions: number
  readonly sourcedHistory: number
  readonly compactedSummary: number
  readonly conversation: number
  readonly toolResults: number
}

export type ProjectToolErrorCategory =
  | 'validation'
  | 'domain'
  | 'revision-conflict'
  | 'stale-source'
  | 'aborted'
  | 'unknown'

export interface ProjectModelCallEvent {
  readonly kind: 'model.call'
  readonly timestampMs: number
  readonly requestId: string
  readonly attemptId: string
  readonly projectId: string
  readonly logicalSessionId: string
  readonly carrierId: string
  readonly role: 'work' | 'memory' | 'manager'
  readonly purpose: 'conversation' | 'compaction' | 'session-title'
  readonly provider: string
  readonly model: string
  readonly turn?: number
  readonly step?: number
  readonly compactionId?: string
  readonly startedAtMs: number
  readonly firstChunkAtMs?: number
  readonly ttftMs?: number
  readonly durationMs: number
  readonly counters: Readonly<Partial<Record<ProjectUsageMetric, number>>>
  readonly cacheHitRate?: number
  readonly finishReason?: string
  readonly outcome: 'completed' | 'failed' | 'cancelled' | 'consumer-closed'
  readonly errorCode?: string
  readonly messageCount: number
  readonly toolCount: number
  readonly botJob?: ProjectBotJobAttribution
}

export interface ProjectRequestDispatchEvent {
  readonly kind: 'request.dispatch'
  readonly timestampMs: number
  readonly dispatchId: string
  readonly projectId?: string
  readonly logicalSessionId?: string
  readonly carrierId: string
  readonly role?: 'work' | 'memory' | 'manager'
  readonly purpose: 'conversation' | 'compaction'
  readonly turn?: number
  readonly step?: number
  readonly compactionId?: string
  readonly attempt: number
  readonly provider: string
  readonly model: string
  readonly systemContentDigest?: string
  readonly frontChanged?: boolean
  readonly startsSeries?: boolean
  readonly messageCount: number
  readonly toolCount: number
  readonly currentBlockCount: number
  readonly newCurrentBlockCount: number
  readonly changedBlockKeys?: readonly string[]
  readonly omissionCount: number
  readonly deliveryCount: number
  readonly previousMessageCount?: number
  readonly prefixRetainedMessages?: number
  readonly totalMessages?: number
  readonly firstDivergentMessageIndex?: number
  readonly midPrefixBreak?: boolean
  readonly toolsDigest?: string
  readonly reasoningEffort?: string
  readonly prefixConfigBreak?: boolean
  readonly prepareMs?: number
  readonly tokenBreakdown?: ProjectRequestTokenBreakdown
}

export interface ProjectToolInvocationEvent {
  readonly kind: 'tool.invocation'
  readonly timestampMs: number
  readonly projectId?: string
  readonly logicalSessionId?: string
  readonly carrierId: string
  readonly role?: 'work' | 'memory' | 'manager'
  readonly turn?: number
  readonly step?: number
  readonly requestId?: string
  readonly invocationId: string
  readonly parentInvocationId?: string
  readonly callId: string
  readonly rootCallId: string
  readonly toolName: string
  readonly startedAtMs: number
  readonly durationMs: number
  readonly isError: boolean
  readonly errorCode?: string
  readonly concludesTurn: boolean
  readonly resultBytes?: number
  readonly paged?: boolean
  readonly errorCategory?: ProjectToolErrorCategory
  readonly loopGuardTriggered?: boolean
}

export interface ProjectCompactionResultEvent {
  readonly kind: 'compaction.result'
  readonly timestampMs: number
  readonly ts: number
  readonly sessionId: string
  readonly projectId?: string
  readonly trigger: 'pressure' | 'context-overflow' | 'manual' | 'model-switch'
  readonly outcome: 'completed' | 'pruned-only' | 'skipped-cooldown' | 'failed'
  readonly preTokens?: number
  readonly postTokens?: number
  readonly compressionRatio?: number
  readonly shadowedSeqCount?: number
  readonly prunedCount?: number
  readonly charsRemoved?: number
  readonly durationMs?: number
  readonly error?: string
}

export interface ProjectLoopGuardEvent {
  readonly kind: 'loop.guard'
  readonly timestampMs: number
  readonly projectId?: string
  readonly logicalSessionId?: string
  readonly carrierId: string
  readonly role?: 'work' | 'memory' | 'manager'
  readonly turn?: number
  readonly step?: number
  readonly action: 'warn' | 'break'
  readonly pattern: string
  readonly count: number
  readonly toolNames?: readonly string[]
}

export interface ProjectContinuitySwitchEvent {
  readonly kind: 'continuity.switch'
  readonly timestampMs: number
  readonly ts: number
  readonly projectId?: string
  readonly fromSessionId: string
  readonly toSessionId?: string
  readonly outcome: 'committed' | 'stale' | 'failed'
  readonly continuation?: 'same_work' | 'other_work' | string
  readonly prepareMs?: number
  readonly importedTurnCount?: number
  readonly checkpointIncluded?: boolean
  readonly error?: string
}

export interface ProjectTurnSettledEvent {
  readonly kind: 'turn.settled'
  readonly timestampMs: number
  readonly projectId?: string
  readonly logicalSessionId?: string
  readonly carrierId: string
  readonly role?: 'work' | 'memory' | 'manager'
  readonly turn: number
  readonly startSeq: number
  readonly endSeq: number
  readonly stepCount: number
  readonly durationMs: number
  readonly reasonKind: TurnEndReason['kind']
  readonly errorCode?: string
  readonly consumedInputCount: number
}

export interface ProjectMemoryBatchEvent {
  readonly kind: 'bot.memory-batch'
  readonly timestampMs: number
  readonly projectId: string
  readonly carrierId?: string
  readonly batchId: string
  readonly batchKind: 'explicit' | 'ordinary'
  readonly status: 'completed' | 'partial' | 'failed' | 'interrupted'
  readonly changeCount: number
  readonly durationMs?: number
  readonly error?: string
}

export interface ProjectSessionManagerEvent {
  readonly kind: 'bot.session-manager'
  readonly timestampMs: number
  readonly projectId: string
  readonly carrierId?: string
  readonly attemptId: string
  readonly outcome: 'decided' | 'failed' | 'cancelled'
  readonly decisionAction?: string
  readonly durationMs: number
  readonly readPoints: number
  readonly errorCode?: string
}

export type ProjectObservabilityEvent =
  | ProjectModelCallEvent
  | ProjectRequestDispatchEvent
  | ProjectToolInvocationEvent
  | ProjectLoopGuardEvent
  | ProjectTurnSettledEvent
  | ProjectMemoryBatchEvent
  | ProjectSessionManagerEvent
  | ProjectCompactionResultEvent
  | ProjectContinuitySwitchEvent

export interface ProjectObservabilitySink {
  emit(event: ProjectObservabilityEvent): void
}

interface ToolResultFrictionMeta {
  readonly resultBytes?: number
  readonly paged?: boolean
  readonly errorCategory?: ProjectToolErrorCategory
}

interface RootObservabilityState {
  readonly sinks: Set<ProjectObservabilitySink>
  readonly toolFrictionByCallId: Map<string, ToolResultFrictionMeta>
  disposeToolListener?: () => void
}

const MAX_STASHED_TOOL_FRICTION = 256
const MAX_OBSERVABILITY_ERROR_CHARS = 512
const stateByRoot = new WeakMap<Context, RootObservabilityState>()
const activeBotJob = new AsyncLocalStorage<ProjectBotJobAttribution>()
const carrierBotJobs = new Map<string, ProjectBotJobAttribution>()
const activeLoopGuardCarriers = new Map<string, number>()

/** Run a callback inside an AsyncLocalStorage bot-job attribution context. */
export function withProjectBotJobContext<T>(botJob: ProjectBotJobAttribution, fn: () => T): T {
  return activeBotJob.run(botJob, fn)
}

/** Return the active bot-job attribution context, if any. */
export function currentProjectBotJobContext(): ProjectBotJobAttribution | undefined {
  return activeBotJob.getStore()
}

/** Bind bot-job attribution for a carrier session across async boundaries; returns an unbind function. */
export function bindProjectCarrierBotJob(carrierId: string, botJob: ProjectBotJobAttribution): () => void {
  const previous = carrierBotJobs.get(carrierId)
  carrierBotJobs.set(carrierId, botJob)
  let released = false
  return () => {
    if (released) return
    released = true
    if (carrierBotJobs.get(carrierId) === botJob) {
      if (previous === undefined) carrierBotJobs.delete(carrierId)
      else carrierBotJobs.set(carrierId, previous)
    }
  }
}

/** Mark a carrier as executing tool calls under an active loop-guard warning for telemetry tagging. */
export async function withProjectLoopGuardActive<T>(carrierId: string, fn: () => Promise<T>): Promise<T> {
  activeLoopGuardCarriers.set(carrierId, (activeLoopGuardCarriers.get(carrierId) ?? 0) + 1)
  try {
    return await fn()
  } finally {
    const next = (activeLoopGuardCarriers.get(carrierId) ?? 1) - 1
    if (next <= 0) activeLoopGuardCarriers.delete(carrierId)
    else activeLoopGuardCarriers.set(carrierId, next)
  }
}

const CHINESE_VALIDATION_ERROR_RE = /无效|缺少|必填|参数|格式错误|格式不正确|超出范围|不能为|必须为|必须是|不合法|校验失败|验证失败|类型错误/

/** Redact common credential patterns and bound overly long raw error bodies in observability telemetry. */
export function redactObservabilityError(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const redacted = value
    .replace(/\bBearer\s+[^\s"',;})]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/(\bapi[_-]?key["']?\s*[=:]\s*["']?)([^\s"',;})&]+)/gi, '$1[REDACTED]')
  if (redacted.length > MAX_OBSERVABILITY_ERROR_CHARS) {
    return `${redacted.slice(0, MAX_OBSERVABILITY_ERROR_CHARS - 1)}…`
  }
  return redacted
}

/** Classify a tool error shape or code into a stable observability friction category. */
export function classifyToolErrorCategory(input: {
  readonly errorCode?: string
  readonly errorMessage?: string
  readonly errorName?: string
  readonly errorKind?: string
}): ProjectToolErrorCategory {
  const code = (input.errorCode ?? '').trim().toUpperCase()
  const message = (input.errorMessage ?? '').trim().toUpperCase()
  const name = (input.errorName ?? '').trim().toUpperCase()
  const kind = (input.errorKind ?? '').trim().toUpperCase()
  const combined = `${code} ${name} ${kind}`

  if (
    /ABORT|CANCEL|INTERRUPT/.test(combined)
    || /\bABORTED\b|\bCANCELLED\b|\bCANCELED\b/.test(message)
  ) {
    return 'aborted'
  }
  if (
    /REVISION|CONFLICT|OPTIMISTIC|CAS_|EXPECTED_REVISION/.test(combined)
    || /REVISION\s*CONFLICT|OPTIMISTIC\s*CONCURRENCY|EXPECTED\s*REVISION/.test(message)
  ) {
    return 'revision-conflict'
  }
  if (
    /STALE|SOURCE_UNAVAILABLE|INVALID[_-]SOURCE|EXPIRED[_-]CURSOR|CURSOR[_-]EXPIRED|UNVERIFIED[_-]SOURCE|UNBOUND[_-]SOURCE/.test(combined)
    || /STALE\s*SOURCE|SOURCE\s*UNAVAILABLE|CURSOR\s*EXPIRED/.test(message)
  ) {
    return 'stale-source'
  }
  if (
    name === 'TOOLARGSERROR'
    || code === 'TOOL_ARGS_ERROR'
    || code === 'INVALID_ARGS'
    || /TOOL[_-]?ARGS[_-]?ERROR|VALIDAT|INVALID[_-](ARG|INPUT|PARAM|RANGE|TOOL|SCHEMA|REQUEST|QUERY|CURSOR|PAYLOAD)|SCHEMA|ZOD|BAD[_-]REQUEST|MISSING[_-]REQUIRED|TYPE[_-]ERROR|PARSE[_-]ERROR|UNKNOWN[_-]TOOL|TOOL[_-]NOT[_-]FOUND/.test(combined)
    || /VALIDATION\s*ERROR|INVALID\s*(ARGUMENT|INPUT|PARAMETER|RANGE)|REQUIRED\s*PROPERTY/.test(message)
    || CHINESE_VALIDATION_ERROR_RE.test(message)
  ) {
    return 'validation'
  }
  if (code.length > 0 && code !== 'UNKNOWN' && code !== 'INTERNAL' && code !== 'INTERNAL_ERROR' && code !== 'EXECUTION_ERROR') {
    return 'domain'
  }
  if (
    /NOT[_-]FOUND|FORBIDDEN|DENIED|PERMISSION|QUOTA|CAPACITY|LIMIT|BUSY|UNAVAILABLE|ARCHIVED|READ[_-]ONLY|ENOENT|EACCES|EPERM/.test(message)
  ) {
    return 'domain'
  }
  return 'unknown'
}

function hasPaginationMarker(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false
  if (Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  if (rec.hasMore === true || rec.has_more === true || rec.paged === true) return true
  if (typeof rec.nextCursor === 'string' && rec.nextCursor.length > 0) return true
  if (typeof rec.next_cursor === 'string' && rec.next_cursor.length > 0) return true
  if (typeof rec.versionsCursor === 'string' && rec.versionsCursor.length > 0) return true
  if (rec.pageInfo !== null && typeof rec.pageInfo === 'object' && (rec.pageInfo as Record<string, unknown>).hasMore === true) return true
  return false
}

/** Extract non-mutating friction metadata (resultBytes, paged, errorCategory) from a tool result object. */
export function inspectToolResultFriction(result: unknown): ToolResultFrictionMeta {
  if (result === null || typeof result !== 'object') return {}
  const rec = result as Record<string, unknown>
  let resultBytes: number | undefined
  let paged: boolean | undefined
  let errorCategory: ProjectToolErrorCategory | undefined

  try {
    if (rec.isError === true) {
      const err = rec.error !== null && typeof rec.error === 'object' ? (rec.error as Record<string, unknown>) : undefined
      const info = err?.info !== null && typeof err?.info === 'object' ? (err?.info as Record<string, unknown>) : undefined
      errorCategory = classifyToolErrorCategory({
        errorCode: typeof info?.code === 'string' ? info.code : typeof err?.code === 'string' ? err.code : undefined,
        errorMessage: typeof err?.message === 'string' ? err.message : typeof rec.error === 'string' ? rec.error : undefined,
        errorName: typeof info?.name === 'string' ? info.name : typeof err?.name === 'string' ? err.name : undefined,
        errorKind: typeof err?.kind === 'string' ? err.kind : undefined,
      })
      if (rec.content !== undefined) {
        resultBytes = Buffer.byteLength(JSON.stringify(rec.content), 'utf8')
      } else if (rec.error !== undefined) {
        resultBytes = Buffer.byteLength(typeof rec.error === 'string' ? rec.error : JSON.stringify(rec.error), 'utf8')
      }
    } else {
      if (hasPaginationMarker(rec)) paged = true
      const content = rec.content
      if (Array.isArray(content)) {
        let bytes = 0
        for (const block of content) {
          if (block !== null && typeof block === 'object' && (block as Record<string, unknown>).type === 'text' && typeof (block as Record<string, unknown>).text === 'string') {
            const text = (block as { text: string }).text
            bytes += Buffer.byteLength(text, 'utf8')
            if (paged !== true) {
              const trimmed = text.trim()
              if (trimmed.startsWith('{') && trimmed.endsWith('}') && (
                trimmed.includes('"hasMore"') || trimmed.includes('"has_more"') || trimmed.includes('"nextCursor"') || trimmed.includes('"next_cursor"') || trimmed.includes('"versionsCursor"') || trimmed.includes('"paged"')
              )) {
                try {
                  if (hasPaginationMarker(JSON.parse(trimmed))) paged = true
                } catch {
                  // Ignore non-JSON text payloads.
                }
              }
            }
          } else {
            bytes += Buffer.byteLength(JSON.stringify(block), 'utf8')
          }
        }
        resultBytes = bytes
      } else if (content !== undefined) {
        resultBytes = Buffer.byteLength(typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
      }
    }
  } catch {
    // Telemetry inspection must never throw or alter tool execution.
  }

  return {
    ...(resultBytes === undefined ? {} : { resultBytes }),
    ...(paged === undefined ? {} : { paged }),
    ...(errorCategory === undefined ? {} : { errorCategory }),
  }
}

interface ToolResultExecutionLike {
  readonly callId?: unknown
  readonly carrierId?: unknown
  readonly agent?: {
    readonly id?: unknown
    readonly session?: { readonly id?: unknown }
  }
}

function extractToolResultCarrierId(exec: ToolResultExecutionLike | undefined): string | undefined {
  if (exec === undefined || exec === null) return undefined
  const sessionId = exec.agent?.session?.id
  if (sessionId !== undefined && sessionId !== null && String(sessionId).length > 0) return String(sessionId)
  const agentId = exec.agent?.id
  if (agentId !== undefined && agentId !== null && String(agentId).length > 0) return String(agentId)
  if (exec.carrierId !== undefined && exec.carrierId !== null && String(exec.carrierId).length > 0) return String(exec.carrierId)
  return undefined
}

function toolFrictionKey(carrierId: string | undefined, callId: string): string {
  return carrierId !== undefined ? `${carrierId}\0${callId}` : callId
}

function attachRootToolFrictionListener(root: Context, state: RootObservabilityState): void {
  if (typeof root.on !== 'function') return
  try {
    const on = root.on as (name: string, listener: (exec: ToolResultExecutionLike, result: unknown) => void, options?: { prepend?: boolean }) => () => void
    state.disposeToolListener = on.call(root, 'tools/result', (exec, result) => {
      if (state.sinks.size === 0) return
      const callId = exec?.callId !== undefined ? String(exec.callId) : undefined
      if (!callId) return
      const meta = inspectToolResultFriction(result)
      if (meta.resultBytes !== undefined || meta.paged !== undefined || meta.errorCategory !== undefined) {
        const key = toolFrictionKey(extractToolResultCarrierId(exec), callId)
        if (state.toolFrictionByCallId.has(key)) {
          state.toolFrictionByCallId.delete(key)
        } else if (state.toolFrictionByCallId.size >= MAX_STASHED_TOOL_FRICTION) {
          const oldest = state.toolFrictionByCallId.keys().next().value
          if (oldest !== undefined) state.toolFrictionByCallId.delete(oldest)
        }
        state.toolFrictionByCallId.set(key, meta)
      }
    }, { prepend: true })
  } catch {
    // Resilient to mock contexts in unit tests that do not expose Cordis event registration.
  }
}

/** Register a synchronous observability sink on the private runtime graph root. */
export function registerProjectObservabilitySink(ctx: Context, sink: ProjectObservabilitySink): () => void {
  const root = ctx[Context.root]
  let state = stateByRoot.get(root)
  if (state === undefined) {
    state = { sinks: new Set(), toolFrictionByCallId: new Map() }
    stateByRoot.set(root, state)
    attachRootToolFrictionListener(root, state)
  }
  state.sinks.add(sink)
  const dispose = () => {
    state.sinks.delete(sink)
    if (state.sinks.size === 0) {
      try { state.disposeToolListener?.() } catch { /* ignore */ }
      state.toolFrictionByCallId.clear()
      stateByRoot.delete(root)
    }
  }
  ctx.effect(() => dispose, 'projects.observability-sink')
  return dispose
}

/** Fast O(1) check to skip payload construction when no observability sink is attached. */
export function hasProjectObservabilitySink(ctx: Context | undefined): boolean {
  if (ctx === undefined) return false
  const state = stateByRoot.get(ctx[Context.root])
  return state !== undefined && state.sinks.size > 0
}

function enrichEvent(state: RootObservabilityState, event: ProjectObservabilityEvent): ProjectObservabilityEvent {
  if (event.kind === 'tool.invocation') {
    const scopedKey = toolFrictionKey(event.carrierId, event.callId)
    let stashed = state.toolFrictionByCallId.get(scopedKey)
    if (stashed !== undefined) {
      state.toolFrictionByCallId.delete(scopedKey)
    } else {
      stashed = state.toolFrictionByCallId.get(event.callId)
      if (stashed !== undefined) state.toolFrictionByCallId.delete(event.callId)
    }
    const resultBytes = event.resultBytes ?? stashed?.resultBytes
    const paged = event.paged ?? stashed?.paged
    const errorCategory = event.errorCategory
      ?? stashed?.errorCategory
      ?? (event.isError ? classifyToolErrorCategory({ errorCode: event.errorCode }) : undefined)
    const loopGuardTriggered = event.loopGuardTriggered
      ?? (activeLoopGuardCarriers.has(event.carrierId) ? true : undefined)
    if (
      resultBytes === event.resultBytes
      && paged === event.paged
      && errorCategory === event.errorCategory
      && loopGuardTriggered === event.loopGuardTriggered
    ) {
      return event
    }
    return {
      ...event,
      ...(resultBytes === undefined ? {} : { resultBytes }),
      ...(paged === undefined ? {} : { paged }),
      ...(errorCategory === undefined ? {} : { errorCategory }),
      ...(loopGuardTriggered === undefined ? {} : { loopGuardTriggered }),
    }
  }
  if (event.kind === 'model.call' && event.botJob === undefined) {
    const botJob = activeBotJob.getStore()
      ?? carrierBotJobs.get(event.carrierId)
      ?? (event.role === 'memory'
        ? { kind: 'memory-bot' as const }
        : event.role === 'manager'
          ? { kind: 'session-manager' as const }
          : undefined)
    if (botJob !== undefined) {
      return { ...event, botJob }
    }
  }
  if (
    (event.kind === 'compaction.result' || event.kind === 'continuity.switch' || event.kind === 'bot.memory-batch')
    && event.error !== undefined
  ) {
    const error = redactObservabilityError(event.error)
    if (error !== event.error) {
      return { ...event, error }
    }
  }
  return event
}

/** Deliver an event to all registered sinks with strict error isolation. */
export function emitProjectObservability(ctx: Context | undefined, event: ProjectObservabilityEvent): void {
  if (ctx === undefined) return
  const state = stateByRoot.get(ctx[Context.root])
  if (state === undefined || state.sinks.size === 0) return
  const enriched = enrichEvent(state, event)
  for (const sink of state.sinks) {
    try {
      sink.emit(enriched)
    } catch {
      // Observability sinks must never interfere with core runtime execution.
    }
  }
}

/** Compute prompt cache hit ratio from provider/normalized token counters. */
export function computeCacheHitRate(
  counters: Readonly<Partial<Record<ProjectUsageMetric, number>>>,
): number | undefined {
  const cacheRead = counters.cacheReadTokens
  if (cacheRead === undefined) return undefined
  const totalPrompt = (counters.inputTokens ?? 0) + cacheRead + (counters.cacheWriteTokens ?? 0)
  if (totalPrompt <= 0) return undefined
  return cacheRead / totalPrompt
}

function sanitizeRunId(runId: string | undefined): string {
  const cleaned = (runId ?? '').replace(/[^a-zA-Z0-9._-]/g, '')
  if (cleaned.length === 0 || /^\.+$/.test(cleaned)) {
    return new Date().toISOString().slice(0, 10)
  }
  return cleaned
}

/** Local append-only JSONL observability sink with strict error isolation. */
export function createJsonlObservabilitySink(options: { readonly dir: string; readonly runId?: string }): ProjectObservabilitySink {
  const filePath = join(options.dir, `observability-${sanitizeRunId(options.runId)}.jsonl`)
  let dirReady = false
  return {
    emit(event: ProjectObservabilityEvent): void {
      try {
        if (!dirReady) {
          mkdirSync(options.dir, { recursive: true })
          dirReady = true
        }
        appendFileSync(filePath, `${JSON.stringify(event)}\n`, 'utf8')
      } catch {
        // Observability sinks must never interfere with core runtime execution.
      }
    },
  }
}

/** Env-gated JSONL sink; returns undefined with zero side effects when unset. */
export function createEnvObservabilitySink(env: NodeJS.ProcessEnv = process.env): ProjectObservabilitySink | undefined {
  const dir = env.DSH_PROJECTS_OBSERVABILITY_DIR?.trim()
  if (!dir) return undefined
  const runId = env.DSH_PROJECTS_OBSERVABILITY_RUN_ID?.trim()
  return createJsonlObservabilitySink({ dir, ...(runId ? { runId } : {}) })
}
