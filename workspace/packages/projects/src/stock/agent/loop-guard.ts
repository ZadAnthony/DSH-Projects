/**
 * Deterministic per-turn doom-loop detector and circuit breaker for ProjectAgent.
 *
 * Complements advisory 1-cycle reminders by catching:
 * 1. Extended 1-cycle identical tool-step repeats beyond advisory thresholds,
 * 2. Multi-step periodic cycles (period 2 and period 3) with identical canonical tool batches,
 * 3. Consecutive all-error tool-step streaks (even when tool names or arguments vary).
 */

import {
  boundContextSummary,
  createUserMessage,
  type ContextFormed,
  type ToolCallBlock,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'project-loop-guard': { kind: 'project-loop-guard' } & ContextFormed
  }
}

export type LoopGuardPattern = 'repeat-1' | 'cycle-2' | 'cycle-3' | 'error-streak'

export interface ProjectLoopGuardOptions {
  /** Enable or disable doom-loop detection (default `true`). */
  readonly enabled?: boolean
  /** Consecutive identical step signatures before injecting a warning (default `8`). */
  readonly repeatWarnThreshold?: number
  /** Consecutive identical step signatures before circuit-breaking the turn (default `10`). */
  readonly repeatBreakThreshold?: number
  /** Consecutive full 2-cycle or 3-cycle repetitions before injecting a warning (default `4`). */
  readonly cycleWarnCount?: number
  /** Consecutive full 2-cycle or 3-cycle repetitions before circuit-breaking the turn (default `6`). */
  readonly cycleBreakCount?: number
  /** Consecutive all-error tool steps before injecting an escalation warning (default `5`). */
  readonly errorStreakWarnThreshold?: number
  /** Consecutive all-error tool steps before circuit-breaking the turn (default `8`). */
  readonly errorStreakBreakThreshold?: number
  /** Maximum characters of step call preview included in warnings/errors (default `300`). */
  readonly previewChars?: number
}

export interface ResolvedProjectLoopGuardOptions {
  readonly enabled: boolean
  readonly repeatWarnThreshold: number
  readonly repeatBreakThreshold: number
  readonly cycleWarnCount: number
  readonly cycleBreakCount: number
  readonly errorStreakWarnThreshold: number
  readonly errorStreakBreakThreshold: number
  readonly previewChars: number
}

export const DEFAULT_LOOP_GUARD_OPTIONS: ResolvedProjectLoopGuardOptions = Object.freeze({
  enabled: true,
  repeatWarnThreshold: 8,
  repeatBreakThreshold: 10,
  cycleWarnCount: 4,
  cycleBreakCount: 6,
  errorStreakWarnThreshold: 5,
  errorStreakBreakThreshold: 8,
  previewChars: 300,
})

export interface StepToolBatchObservation {
  readonly toolCalls: readonly Pick<ToolCallBlock, 'name' | 'arguments'>[]
  readonly allErrored: boolean
}

export type LoopGuardDecision =
  | { readonly kind: 'allow' }
  | {
    readonly kind: 'warn'
    readonly pattern: LoopGuardPattern
    readonly count: number
    readonly message: UserMessage
  }
  | {
    readonly kind: 'break'
    readonly pattern: LoopGuardPattern
    readonly count: number
    readonly message: string
  }

interface StepRecord {
  readonly signature: string
  readonly preview: string
  readonly allErrored: boolean
}

function assertPositiveInt(value: number, minimum: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`invalid Project loopGuard.${label}: expected integer >= ${minimum}, got ${String(value)}`)
  }
}

/** Validate and fill defaults for {@link ProjectLoopGuardOptions}. */
export function resolveProjectLoopGuardOptions(
  options?: ProjectLoopGuardOptions,
): ResolvedProjectLoopGuardOptions {
  const resolved: ResolvedProjectLoopGuardOptions = {
    enabled: options?.enabled ?? DEFAULT_LOOP_GUARD_OPTIONS.enabled,
    repeatWarnThreshold: options?.repeatWarnThreshold ?? DEFAULT_LOOP_GUARD_OPTIONS.repeatWarnThreshold,
    repeatBreakThreshold: options?.repeatBreakThreshold ?? DEFAULT_LOOP_GUARD_OPTIONS.repeatBreakThreshold,
    cycleWarnCount: options?.cycleWarnCount ?? DEFAULT_LOOP_GUARD_OPTIONS.cycleWarnCount,
    cycleBreakCount: options?.cycleBreakCount ?? DEFAULT_LOOP_GUARD_OPTIONS.cycleBreakCount,
    errorStreakWarnThreshold: options?.errorStreakWarnThreshold ?? DEFAULT_LOOP_GUARD_OPTIONS.errorStreakWarnThreshold,
    errorStreakBreakThreshold: options?.errorStreakBreakThreshold ?? DEFAULT_LOOP_GUARD_OPTIONS.errorStreakBreakThreshold,
    previewChars: options?.previewChars ?? DEFAULT_LOOP_GUARD_OPTIONS.previewChars,
  }
  if (typeof resolved.enabled !== 'boolean') {
    throw new Error('invalid Project loopGuard.enabled: expected boolean')
  }
  assertPositiveInt(resolved.repeatWarnThreshold, 2, 'repeatWarnThreshold')
  assertPositiveInt(resolved.repeatBreakThreshold, 3, 'repeatBreakThreshold')
  if (resolved.repeatBreakThreshold <= resolved.repeatWarnThreshold) {
    throw new Error('invalid Project loopGuard: repeatBreakThreshold must be greater than repeatWarnThreshold')
  }
  assertPositiveInt(resolved.cycleWarnCount, 2, 'cycleWarnCount')
  assertPositiveInt(resolved.cycleBreakCount, 3, 'cycleBreakCount')
  if (resolved.cycleBreakCount <= resolved.cycleWarnCount) {
    throw new Error('invalid Project loopGuard: cycleBreakCount must be greater than cycleWarnCount')
  }
  assertPositiveInt(resolved.errorStreakWarnThreshold, 2, 'errorStreakWarnThreshold')
  assertPositiveInt(resolved.errorStreakBreakThreshold, 3, 'errorStreakBreakThreshold')
  if (resolved.errorStreakBreakThreshold <= resolved.errorStreakWarnThreshold) {
    throw new Error('invalid Project loopGuard: errorStreakBreakThreshold must be greater than errorStreakWarnThreshold')
  }
  assertPositiveInt(resolved.previewChars, 16, 'previewChars')
  return Object.freeze(resolved)
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted = Object.create(null) as Record<string, unknown>
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortJsonValue(record[key])
    }
    return sorted
  }
  return value
}

/**
 * Canonicalize raw JSON tool-call arguments with deep key sorting so object
 * property order does not mask repeated calls. Invalid JSON falls back to a
 * tagged trimmed string so malformed repeated calls still match deterministically.
 */
export function canonicalizeToolArguments(rawArguments: string): string {
  try {
    return `json:${JSON.stringify(sortJsonValue(JSON.parse(rawArguments)))}`
  } catch {
    return `raw:${JSON.stringify(rawArguments.trim())}`
  }
}

function previewText(text: string, cap: number): string {
  if (text.length <= cap) return text
  return `${text.slice(0, cap)}… (+${text.length - cap} more chars)`
}

/** Build a deterministic signature and bounded human-readable preview for one step's tool batch. */
export function canonicalizeToolBatch(
  observation: StepToolBatchObservation,
  previewChars = DEFAULT_LOOP_GUARD_OPTIONS.previewChars,
): { readonly signature: string; readonly preview: string } {
  const entries = observation.toolCalls
    .map(call => {
      const canonicalArgs = canonicalizeToolArguments(call.arguments)
      const displayArgs = canonicalArgs.startsWith('json:') ? canonicalArgs.slice(5) : canonicalArgs.slice(4)
      return {
        key: JSON.stringify([call.name, canonicalArgs]),
        label: `${call.name}(${displayArgs})`,
      }
    })
    .sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0)

  const signature = JSON.stringify({
    calls: entries.map(entry => entry.key),
    allErrored: observation.allErrored,
  })
  const preview = previewText(entries.map(entry => entry.label).join(', '), previewChars)
  return { signature, preview }
}

/** Rotation-invariant canonical key for a periodic signature cycle. */
function canonicalCycleKey(period: 2 | 3, signatures: readonly string[]): string {
  let smallest = JSON.stringify(signatures)
  for (let shift = 1; shift < period; shift++) {
    const rotated = JSON.stringify([...signatures.slice(shift), ...signatures.slice(0, shift)])
    if (rotated < smallest) smallest = rotated
  }
  return `${period}:${smallest}`
}

/** Count consecutive full repetitions of a primitive `period`-step cycle at the tail of `history`. */
function trailingCycle(
  history: readonly StepRecord[],
  period: 2 | 3,
): { readonly count: number; readonly key: string; readonly previews: readonly string[] } | undefined {
  const n = history.length
  if (n < period * 2) return undefined
  const block = history.slice(n - period, n)
  const firstSig = block[0]!.signature
  // Reject degenerate 1-cycles (e.g. [A, A] or [A, A, A]); period 2 and 3 are prime.
  if (block.every(item => item.signature === firstSig)) return undefined

  let cycles = 1
  for (let start = n - period * 2; start >= 0; start -= period) {
    let matches = true
    for (let offset = 0; offset < period; offset++) {
      if (history[start + offset]!.signature !== block[offset]!.signature) {
        matches = false
        break
      }
    }
    if (!matches) break
    cycles++
  }
  if (cycles < 2) return undefined
  return {
    count: cycles,
    key: canonicalCycleKey(period, block.map(item => item.signature)),
    previews: block.map(item => item.preview),
  }
}

function buildWarningMessage(summary: string, text: string): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'project-loop-guard',
      form: 'notice',
      summary: boundContextSummary(summary),
    },
  })
}

/**
 * Per-turn stateful loop guard. Call {@link observe} after each tool-bearing step
 * and {@link reset} whenever genuine human steering changes direction mid-turn.
 */
export class ProjectLoopGuard {
  readonly options: ResolvedProjectLoopGuardOptions
  private readonly history: StepRecord[] = []
  private errorStreak = 0
  private activeRepeatWarned = false
  private activeCycleWarnKey: string | undefined
  private activeErrorStreakWarned = false

  constructor(options?: ProjectLoopGuardOptions) {
    this.options = resolveProjectLoopGuardOptions(options)
  }

  /** Clear accumulated turn history (e.g. after a live human steer interjection). */
  reset(): void {
    this.history.length = 0
    this.errorStreak = 0
    this.activeRepeatWarned = false
    this.activeCycleWarnKey = undefined
    this.activeErrorStreakWarned = false
  }

  /** Record one completed tool-bearing step and decide whether to allow, warn, or circuit-break. */
  observe(observation: StepToolBatchObservation): LoopGuardDecision {
    if (!this.options.enabled || observation.toolCalls.length === 0) {
      return { kind: 'allow' }
    }

    const { signature, preview } = canonicalizeToolBatch(observation, this.options.previewChars)
    this.history.push({ signature, preview, allErrored: observation.allErrored })

    // 1. Consecutive identical step signatures (1-cycle)
    let repeatRun = 1
    for (let index = this.history.length - 2; index >= 0; index--) {
      if (this.history[index]!.signature !== signature) break
      repeatRun++
    }
    if (repeatRun < this.options.repeatWarnThreshold) {
      this.activeRepeatWarned = false
    }

    // 2. Multi-step periodic cycles (2-cycle and 3-cycle)
    const cycle2 = trailingCycle(this.history, 2)
    const cycle3 = trailingCycle(this.history, 3)
    const activeCycle = cycle2 !== undefined && cycle2.count >= this.options.cycleWarnCount
      ? { pattern: 'cycle-2' as const, period: 2 as const, ...cycle2 }
      : cycle3 !== undefined && cycle3.count >= this.options.cycleWarnCount
        ? { pattern: 'cycle-3' as const, period: 3 as const, ...cycle3 }
        : undefined
    if (activeCycle === undefined) {
      this.activeCycleWarnKey = undefined
    }

    // 3. Consecutive all-error tool-step streak
    if (observation.allErrored) {
      this.errorStreak++
    } else {
      this.errorStreak = 0
      this.activeErrorStreakWarned = false
    }

    // Check hard circuit-break conditions first so no wasted warning fires on a breaking step.
    if (repeatRun >= this.options.repeatBreakThreshold) {
      return {
        kind: 'break',
        pattern: 'repeat-1',
        count: repeatRun,
        message: `Loop guard stopped the turn: the identical tool step repeated ${repeatRun} consecutive times without progress (${preview}).`,
      }
    }
    if (cycle2 !== undefined && cycle2.count >= this.options.cycleBreakCount) {
      return {
        kind: 'break',
        pattern: 'cycle-2',
        count: cycle2.count,
        message: `Loop guard stopped the turn: a 2-step tool cycle repeated ${cycle2.count} consecutive times without progress (${cycle2.previews.join(' -> ')}).`,
      }
    }
    if (cycle3 !== undefined && cycle3.count >= this.options.cycleBreakCount) {
      return {
        kind: 'break',
        pattern: 'cycle-3',
        count: cycle3.count,
        message: `Loop guard stopped the turn: a 3-step tool cycle repeated ${cycle3.count} consecutive times without progress (${cycle3.previews.join(' -> ')}).`,
      }
    }
    if (this.errorStreak >= this.options.errorStreakBreakThreshold) {
      return {
        kind: 'break',
        pattern: 'error-streak',
        count: this.errorStreak,
        message: `Loop guard stopped the turn: ${this.errorStreak} consecutive tool steps ended with all tool calls failing (latest: ${preview}).`,
      }
    }

    // Check one-time escalation warnings.
    if (repeatRun >= this.options.repeatWarnThreshold && !this.activeRepeatWarned) {
      this.activeRepeatWarned = true
      return {
        kind: 'warn',
        pattern: 'repeat-1',
        count: repeatRun,
        message: buildWarningMessage(
          `loop warning: repeated step × ${repeatRun}`,
          `Loop guard warning: you have executed the exact same tool step ${repeatRun} consecutive times (${preview}). `
          + `This loop is not making progress and the turn will be stopped automatically if it reaches ${this.options.repeatBreakThreshold} consecutive repeats. `
          + 'Stop repeating this step, reassess the latest tool output, and either change your approach/arguments or report the blocker directly.',
        ),
      }
    }

    if (activeCycle !== undefined && this.activeCycleWarnKey !== activeCycle.key) {
      this.activeCycleWarnKey = activeCycle.key
      return {
        kind: 'warn',
        pattern: activeCycle.pattern,
        count: activeCycle.count,
        message: buildWarningMessage(
          `loop warning: ${activeCycle.period}-step cycle × ${activeCycle.count}`,
          `Loop guard warning: you are repeating a ${activeCycle.period}-step tool cycle (${activeCycle.previews.join(' -> ')}) for ${activeCycle.count} consecutive cycles. `
          + `This cycle is not making progress and the turn will be stopped automatically if it reaches ${this.options.cycleBreakCount} consecutive cycles. `
          + 'Break out of this cycle immediately: inspect why the previous steps failed to advance the task and choose a genuinely different approach or explain the blocker.',
        ),
      }
    }

    if (this.errorStreak >= this.options.errorStreakWarnThreshold && !this.activeErrorStreakWarned) {
      this.activeErrorStreakWarned = true
      return {
        kind: 'warn',
        pattern: 'error-streak',
        count: this.errorStreak,
        message: buildWarningMessage(
          `loop warning: ${this.errorStreak} consecutive failed tool steps`,
          `Loop guard warning: every tool call has failed for ${this.errorStreak} consecutive steps (latest: ${preview}). `
          + `The turn will be stopped automatically if consecutive all-error steps reach ${this.options.errorStreakBreakThreshold}. `
          + 'Stop retrying failing calls blindly: diagnose the underlying error, verify prerequisites/paths/permissions, change strategy, or explain the blocker clearly.',
        ),
      }
    }

    return { kind: 'allow' }
  }
}
