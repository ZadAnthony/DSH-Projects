/**
 * Zero-side-effect baseline observability export seam for Step 2 measurement.
 * When no sink is registered on `ctx.root`, all emit calls are a single WeakMap lookup no-op.
 * Registered sinks are isolated in try/catch and never interfere with runtime execution.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { TurnEndReason } from '@deepseek-ai/dsh-session'
import type { ProjectUsageMetric } from './model/schema.ts'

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
  | ProjectTurnSettledEvent
  | ProjectMemoryBatchEvent
  | ProjectSessionManagerEvent

export interface ProjectObservabilitySink {
  emit(event: ProjectObservabilityEvent): void
}

const sinksByRoot = new WeakMap<Context, Set<ProjectObservabilitySink>>()

/** Register a synchronous observability sink on the private runtime graph root. */
export function registerProjectObservabilitySink(ctx: Context, sink: ProjectObservabilitySink): () => void {
  const root = ctx.root
  let set = sinksByRoot.get(root)
  if (set === undefined) {
    set = new Set()
    sinksByRoot.set(root, set)
  }
  set.add(sink)
  const dispose = () => {
    set.delete(sink)
    if (set.size === 0) sinksByRoot.delete(root)
  }
  ctx.effect(() => dispose, 'projects.observability-sink')
  return dispose
}

/** Fast O(1) check to skip payload construction when no observability sink is attached. */
export function hasProjectObservabilitySink(ctx: Context | undefined): boolean {
  if (ctx === undefined) return false
  const set = sinksByRoot.get(ctx.root)
  return set !== undefined && set.size > 0
}

/** Deliver an event to all registered sinks with strict error isolation. */
export function emitProjectObservability(ctx: Context | undefined, event: ProjectObservabilityEvent): void {
  if (ctx === undefined) return
  const set = sinksByRoot.get(ctx.root)
  if (set === undefined || set.size === 0) return
  for (const sink of set) {
    try {
      sink.emit(event)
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
