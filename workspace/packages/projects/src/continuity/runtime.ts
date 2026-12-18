/** One post-flush evaluation and its actual preparation/publication responsibility. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-token-meter'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import type { ProjectTurnSettled } from '../stock/request/harness.ts'
import type { ProjectStore } from '../records/records.ts'
import type { ProjectMembership } from '../records/records-types.ts'
import type { ContinuityGatingSkipReason, EvaluationEnvelope, MainCarrierSwitchResult, SessionManagerDecision } from './types.ts'
import type { MainAdmissionCoordinator } from './admission.ts'
import type { MainContinuityHistory } from './history.ts'
import type { MainHistoryWindow } from './history-types.ts'
import type { MainSessionManager } from './manager.ts'
import type { PreparedMainCarrier } from './native.ts'
import { bindProjectCarrierBotJob, emitProjectObservability, hasProjectObservabilitySink, withProjectBotJobContext } from '../stock/observability.ts'

interface ContinuityPorts {
  current(hostSessionId: string): ProjectMembership | undefined
  configuration(agent: Agent, membership: ProjectMembership): Promise<string>
  safe(agent: Agent): Promise<() => void>
  ensureManager(projectId: string): Promise<Agent>
  prepare(envelope: EvaluationEnvelope, agent: Agent, window: MainHistoryWindow, signal: AbortSignal, assertValid: () => void): Promise<PreparedMainCarrier>
  activate(prepared: PreparedMainCarrier): Promise<void>
  abandon(envelope: EvaluationEnvelope, prepared: PreparedMainCarrier): Promise<void>
}
/** One actual native notification, not a message or a retryable evaluation. */
interface SettledTurnReceipt {
  readonly fact: ProjectTurnSettled
  readonly projectId: string
  readonly mainSessionId: string
  readonly header: EvaluationEnvelope['header']
  readonly turn: EvaluationEnvelope['turn']
  readonly epoch: number
}
interface Attempt {
  readonly agent: Agent
  readonly envelope: EvaluationEnvelope
  readonly abort: AbortController
  done: Promise<void>
  committed: boolean
  readonly settlements: Promise<unknown>[]
}
interface DebouncedTurn {
  readonly receipt: SettledTurnReceipt
  readonly timer: ReturnType<typeof setTimeout>
  readonly unbind: () => void
  readonly done: Promise<void>
  readonly resolve: () => void
}
export interface ProjectSessionManagerStatus {
  readonly lastOutcome?: 'decided' | 'failed' | 'cancelled'
  readonly lastAction?: string
  readonly lastError?: string
  readonly updatedAt?: number
}
export interface MainContinuityRuntimeOptions {
  /** Debounce delay (ms) before starting evaluation after a settled turn. Default: 2000. */
  readonly debounceMs?: number
  /** Skip evaluation on turn <= 1 when the main session has only 1 carrier (no prior history carrier). Default: true. */
  readonly skipFirstTurnWhenSingleCarrier?: boolean
  /** Skip evaluation on short pure acknowledgment/continuation turns when context utilization is comfortably low (< 50%). Default: true. */
  readonly skipTrivialContinuations?: boolean
  /** Context utilization threshold below which low-utilization turn cadence gating applies (0..1). Default: 0.35. */
  readonly lowUtilizationThreshold?: number
  /** Turn cadence when context utilization is strictly below lowUtilizationThreshold (<= 1 disables gating). Default: 3 (1 when skipFirstTurnWhenSingleCarrier is explicitly false). */
  readonly lowUtilizationTurnCadence?: number
}
const DEFAULT_DEBOUNCE_MS = 2_000
const DEFAULT_SKIP_FIRST_TURN_WHEN_SINGLE_CARRIER = true
const DEFAULT_SKIP_TRIVIAL_CONTINUATIONS = true
export const DEFAULT_LOW_UTILIZATION_THRESHOLD = 0.35
export const DEFAULT_LOW_UTILIZATION_TURN_CADENCE = 3
export const TRIVIAL_CONTINUATION_MAX_UTILIZATION = 0.5
export const TRIVIAL_CONTINUATION_MAX_CHARS = 12
const MAX_PROJECT_STATUS_ENTRIES = 1_024
const MAX_RECORDED_GATING_SKIPS = 2_048
const EXPLICIT_TOPIC_SWITCH_RE = /换个话题|换话题|新话题|开个新会话|开启新会话|切个新会话|切换主题|切换话题|总结交接|另起一个新?会话|另起新会话|先停当前|停下当前|暂停当前|转向(?:另|新)一个?(?:话题|主题|任务)|new topic|switch topic|different task|handoff|start fresh/iu
const TRIVIAL_CONTINUATION_PHRASES: ReadonlySet<string> = new Set([
  '继续', '继续吧', '请继续',
  '好', '好的', '好哒', '好吧', '好嘞',
  '行', '可以', '没问题',
  '收到', '明白', '明白了', '了解', '知道了', '懂了',
  '嗯', '嗯嗯', '是的', '对', '对的',
  '谢谢', '感谢', '多谢', '辛苦了',
  'ok', 'okay', 'k', 'yes', 'yep', 'yeah', 'sure',
  'go', 'go on', 'go ahead', 'continue', 'proceed',
  'got it', 'thanks', 'thank you', 'thx', 'ty', 'lgtm',
])

/** Strict allowlist matching short, pure continuation/acknowledgment messages (never questions or topic switches). */
export function isTrivialContinuationText(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0 || trimmed.length > TRIVIAL_CONTINUATION_MAX_CHARS) return false
  const normalized = trimmed.replace(/[。！!.,，~～…]+$/u, '').trim().toLowerCase()
  return TRIVIAL_CONTINUATION_PHRASES.has(normalized)
}

/** Explicit topic-switch, handoff, or new-task cues that always bypass low-utilization turn-cadence gating. */
export function hasExplicitTopicSwitchCue(text: string): boolean {
  return EXPLICIT_TOPIC_SWITCH_RE.test(text)
}
import { isMainBusinessInput } from './business-input.ts'

import type {} from './events.ts'

/** Store owns publication, native services own execution, this owner joins their finite attempt. */
export class MainContinuityRuntime {
  private readonly attempts = new Map<string, Attempt>()
  private readonly records = new Map<Promise<void>, string>()
  private readonly pendingTurns = new Map<string, SettledTurnReceipt>()
  private readonly debouncedTurns = new Map<string, DebouncedTurn>()
  private readonly latestTurns = new Map<string, number>()
  private readonly recordedGatingSkips = new Set<string>()
  private readonly projectStatuses = new Map<string, ProjectSessionManagerStatus>()
  private readonly suspendedProjects = new Set<string>()
  private readonly debounceMs: number
  private readonly skipFirstTurnWhenSingleCarrier: boolean
  private readonly skipTrivialContinuations: boolean
  private readonly lowUtilizationThreshold: number
  private readonly lowUtilizationTurnCadence: number
  private closing = false
  constructor(private readonly ctx: Context, private readonly store: ProjectStore, readonly admission: MainAdmissionCoordinator,
    private readonly history: MainContinuityHistory, private readonly manager: MainSessionManager,
    private readonly timeoutMs: number, private readonly ports: ContinuityPorts, options?: MainContinuityRuntimeOptions) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new Error('Session manager timeout must be a positive platform-supported millisecond integer.')
    const debounceMs = options?.debounceMs ?? DEFAULT_DEBOUNCE_MS
    if (!Number.isSafeInteger(debounceMs) || debounceMs < 0 || debounceMs > 2_147_483_647) throw new Error('Session manager debounce must be a non-negative platform-supported millisecond integer.')
    this.debounceMs = debounceMs
    this.skipFirstTurnWhenSingleCarrier = options?.skipFirstTurnWhenSingleCarrier ?? DEFAULT_SKIP_FIRST_TURN_WHEN_SINGLE_CARRIER
    this.skipTrivialContinuations = options?.skipTrivialContinuations ?? DEFAULT_SKIP_TRIVIAL_CONTINUATIONS
    const lowUtilizationThreshold = options?.lowUtilizationThreshold ?? DEFAULT_LOW_UTILIZATION_THRESHOLD
    if (!Number.isFinite(lowUtilizationThreshold) || lowUtilizationThreshold < 0 || lowUtilizationThreshold > 1) {
      throw new Error('Session manager lowUtilizationThreshold must be a finite number in [0, 1].')
    }
    this.lowUtilizationThreshold = lowUtilizationThreshold
    const lowUtilizationTurnCadence = options?.lowUtilizationTurnCadence
      ?? (this.skipFirstTurnWhenSingleCarrier ? DEFAULT_LOW_UTILIZATION_TURN_CADENCE : 1)
    if (!Number.isSafeInteger(lowUtilizationTurnCadence) || lowUtilizationTurnCadence < 0) {
      throw new Error('Session manager lowUtilizationTurnCadence must be a non-negative safe integer.')
    }
    this.lowUtilizationTurnCadence = lowUtilizationTurnCadence
  }

  /** Latest recorded Session Manager evaluation status for a project (empty when none recorded yet). */
  readProjectStatus(projectId: string): ProjectSessionManagerStatus {
    const status = this.projectStatuses.get(projectId)
    return status === undefined ? {} : { ...status }
  }

  private recordProjectStatus(projectId: string, outcome: string, action?: string, error?: string): void {
    const lastOutcome: ProjectSessionManagerStatus['lastOutcome'] = outcome === 'keep' || outcome === 'committed'
      ? 'decided'
      : outcome === 'cancelled' || outcome === 'stale'
        ? 'cancelled'
        : 'failed'
    const entry: ProjectSessionManagerStatus = {
      lastOutcome,
      ...(action === undefined ? {} : { lastAction: action }),
      ...(lastOutcome !== 'decided' && error !== undefined ? { lastError: error } : {}),
      updatedAt: Date.now(),
    }
    if (this.projectStatuses.has(projectId)) this.projectStatuses.delete(projectId)
    this.projectStatuses.set(projectId, entry)
    while (this.projectStatuses.size > MAX_PROJECT_STATUS_ENTRIES) {
      const oldest = this.projectStatuses.keys().next().value
      if (oldest === undefined) break
      this.projectStatuses.delete(oldest)
    }
  }

  /** Receive only a real post-flush fact; the main reply never waits for evaluation. */
  onSettledTurn(fact: ProjectTurnSettled): 'scheduled' | 'excluded' | 'duplicate' | 'deferred' {
    if (this.closing || fact.signal.aborted || fact.reason.kind !== 'completed' || !fact.consumedInputs.some(input => isMainBusinessInput(input.source.kind))) return 'excluded'
    const membership = this.ports.current(String(fact.agent.id))
    if (membership?.session.role !== 'main' || membership.session.archived || membership.project.archived || this.suspendedProjects.has(membership.project.id)) return 'excluded'
    if (this.skipFirstTurnWhenSingleCarrier && fact.turn <= 1 && (membership.session.carriers?.length ?? 1) <= 1) return 'excluded'
    const key = `${membership.project.id}/${membership.session.id}`
    if (this.skipFirstTurnWhenSingleCarrier && fact.turn <= 1 && (membership.session.carriers?.length ?? 1) > 1) {
      const skippedUtilization = this.shouldSkipNewlyHandedOffFirstTurn(fact, membership, key)
      if (skippedUtilization !== undefined) {
        this.recordGatingSkip(fact, membership, 'newly_handed_off_first_turn', skippedUtilization)
        return 'excluded'
      }
    }
    if (this.skipTrivialContinuations && this.shouldSkipTrivialContinuation(fact, membership, key)) return 'excluded'
    const cadenceSkippedUtilization = this.shouldGateByLowUtilizationCadence(fact, membership, key)
    if (cadenceSkippedUtilization !== undefined) {
      this.recordGatingSkip(fact, membership, 'low_utilization_cadence', cadenceSkippedUtilization)
      return 'excluded'
    }
    const turn = { hostSessionId: String(fact.agent.id), sessionCreatedAt: fact.agent.session.header.createdAt,
      turnStartSeq: Number(fact.startSeq), turnEndSeq: Number(fact.endSeq) }
    const turnOwner = `${turn.hostSessionId}/${turn.sessionCreatedAt}`
    if ((this.latestTurns.get(turnOwner) ?? -1) >= turn.turnStartSeq) return 'duplicate'
    this.latestTurns.set(turnOwner, turn.turnStartSeq)
    const capture = this.admission.capture(membership.project.id, membership.session.id)
    const receipt: SettledTurnReceipt = { fact, projectId: membership.project.id, mainSessionId: membership.session.id,
      header: fact.agent.session.header, turn, epoch: capture.epoch }
    const previous = this.attempts.get(key)
    if (previous !== undefined) {
      // A newer real normal turn supersedes an older unstarted receipt. Keep
      // its original epoch/header/cut until the original owner actually joins.
      this.cancelDebounced(key)
      this.pendingTurns.set(key, receipt)
      this.cancelAttempt(previous, 'A newer normal main turn completed.')
      return 'deferred'
    }
    return this.scheduleStart(receipt) ? 'scheduled' : 'excluded'
  }

  /** Persist a lightweight, non-UI diagnostic fact when continuity gating skips invoking the Session Manager Bot. */
  private recordGatingSkip(
    fact: ProjectTurnSettled,
    membership: ProjectMembership,
    reason: ContinuityGatingSkipReason,
    utilization?: number,
  ): void {
    const hostSessionId = String(fact.agent.id)
    const sessionCreatedAt = fact.agent.session.header.createdAt
    const turnStartSeq = Number(fact.startSeq)
    const turnEndSeq = Number(fact.endSeq)
    if (turnEndSeq <= turnStartSeq) return
    const dedupKey = `${hostSessionId}/${sessionCreatedAt}/${turnStartSeq}`
    if (this.recordedGatingSkips.has(dedupKey)) return
    this.recordedGatingSkips.add(dedupKey)
    if (this.recordedGatingSkips.size > MAX_RECORDED_GATING_SKIPS) {
      const oldest = this.recordedGatingSkips.values().next().value
      if (oldest !== undefined) this.recordedGatingSkips.delete(oldest)
    }
    const now = Date.now()
    const capture = this.admission.capture(membership.project.id, membership.session.id)
    const envelope: EvaluationEnvelope = {
      attemptId: `main-continuity-skip-${randomUUID()}`,
      projectId: membership.project.id,
      mainSessionId: membership.session.id,
      hostSessionId,
      header: fact.agent.session.header,
      turn: { hostSessionId, sessionCreatedAt, turnStartSeq, turnEndSeq },
      epoch: capture.epoch,
      sessionRevision: membership.session.revision,
      configurationRevision: '',
      startedAt: now,
    }
    const carriers = membership.session.carriers
    const carriersCount = Math.max(1, carriers?.length ?? 1)
    const matchedCarrier = carriers?.find(carrier => carrier.hostSessionId === hostSessionId)
      ?? carriers?.find(carrier => carrier.isCurrent)
    const carrierSequence = Math.max(1, matchedCarrier?.sequence ?? carriersCount)
    fact.agent.session.append('projects/main-continuity', {
      envelope,
      phase: 'gating-skipped',
      reason,
      turn: fact.turn,
      carrierSequence,
      carriersCount,
      ...(utilization === undefined ? {} : { utilization }),
      threshold: this.lowUtilizationThreshold,
      at: new Date(now).toISOString(),
    })
    const recording = Promise.resolve()
      .then(() => this.ctx.sessions.flush(fact.agent.session))
      .then(() => {})
      .catch(error => {
        this.ctx.logger?.warn?.('projects: main continuity gating-skipped flush failed', error)
      })
      .finally(() => {
        this.records.delete(recording)
      })
    this.records.set(recording, membership.project.id)
  }

  /** Protect newly handed-off carriers on Turn 1 at low context utilization unless the user explicitly asks to switch sessions/topics. */
  private shouldSkipNewlyHandedOffFirstTurn(fact: ProjectTurnSettled, membership: ProjectMembership, key: string): number | undefined {
    if (this.lowUtilizationThreshold <= 0) return undefined
    if (this.attempts.has(key) || this.debouncedTurns.has(key) || this.pendingTurns.has(key)) return undefined
    if (membership.session.mainPreparations?.some(prep => prep.state === 'unpublished')) return undefined
    const session = fact.agent.session
    let sawDecision = false
    for (let seq = Number(session.seq) - 1; seq >= 0; seq--) {
      const event = session.eventAt(SessionSeq(seq))
      if (event === undefined) continue
      if (event.type === 'compaction/summary') return undefined
      if (!sawDecision && event.type === 'projects/main-continuity' && event.data.phase === 'decision') {
        sawDecision = true
        if (event.data.decision?.decision === 'switch') return undefined
      }
    }
    const utilization = this.readContextUtilization(session, true)
    if (utilization === undefined || utilization >= this.lowUtilizationThreshold) return undefined
    const businessInputs = fact.consumedInputs.filter(input => isMainBusinessInput(input.source.kind))
    for (const input of businessInputs) {
      if (input.source.kind !== 'user') continue
      const inputEvent = session.eventAt(input.eventSeq)
      if (inputEvent?.type !== 'user/message' || String(inputEvent.data.id) !== String(input.messageId)) return undefined
      const text = inputEvent.data.content.map(block => block.type === 'text' ? block.text : '').join('')
      if (hasExplicitTopicSwitchCue(text)) return undefined
    }
    return utilization
  }

  /** Conservatively skip pure continuation/acknowledgment turns only when context utilization is comfortably low and no switch signal is pending. */
  private shouldSkipTrivialContinuation(fact: ProjectTurnSettled, membership: ProjectMembership, key: string): boolean {
    if (this.attempts.has(key) || this.debouncedTurns.has(key) || this.pendingTurns.has(key)) return false
    if (membership.session.mainPreparations?.some(prep => prep.state === 'unpublished')) return false
    const session = fact.agent.session
    for (let seq = Number(session.seq) - 1; seq >= 0; seq--) {
      const event = session.eventAt(SessionSeq(seq))
      if (event?.type === 'projects/main-continuity' && event.data.phase === 'decision') {
        if (event.data.decision?.decision === 'switch') return false
        break
      }
    }
    const businessInputs = fact.consumedInputs.filter(input => isMainBusinessInput(input.source.kind))
    if (businessInputs.length !== 1 || businessInputs[0]!.source.kind !== 'user') return false
    const inputEvent = session.eventAt(businessInputs[0]!.eventSeq)
    if (inputEvent?.type !== 'user/message' || String(inputEvent.data.id) !== String(businessInputs[0]!.messageId)) return false
    if (inputEvent.data.content.length === 0 || inputEvent.data.content.some(block => block.type !== 'text')) return false
    const text = inputEvent.data.content.map(block => block.type === 'text' ? block.text : '').join('')
    if (!isTrivialContinuationText(text)) return false
    const utilization = this.readContextUtilization(session)
    return utilization !== undefined && utilization < TRIVIAL_CONTINUATION_MAX_UTILIZATION
  }

  /** Gate intermediate turns at low context utilization unless compaction occurred, a switch is pending, or the user signals a topic/task switch. */
  private shouldGateByLowUtilizationCadence(fact: ProjectTurnSettled, membership: ProjectMembership, key: string): number | undefined {
    if (this.lowUtilizationTurnCadence <= 1 || this.lowUtilizationThreshold <= 0) return undefined
    if (fact.turn % this.lowUtilizationTurnCadence === 0) return undefined
    if (this.attempts.has(key) || this.debouncedTurns.has(key) || this.pendingTurns.has(key)) return undefined
    if (membership.session.mainPreparations?.some(prep => prep.state === 'unpublished')) return undefined
    const session = fact.agent.session
    let sawDecision = false
    for (let seq = Number(session.seq) - 1; seq >= 0; seq--) {
      const event = session.eventAt(SessionSeq(seq))
      if (event === undefined) continue
      if (event.type === 'compaction/summary') return undefined
      if (!sawDecision && event.type === 'projects/main-continuity' && event.data.phase === 'decision') {
        sawDecision = true
        if (event.data.decision?.decision === 'switch') return undefined
      }
    }
    const utilization = this.readContextUtilization(session, true)
    if (utilization === undefined || utilization >= this.lowUtilizationThreshold) return undefined
    const businessInputs = fact.consumedInputs.filter(input => isMainBusinessInput(input.source.kind))
    if (businessInputs.length === 0) return undefined
    for (const input of businessInputs) {
      if (input.source.kind !== 'user') return undefined
      const inputEvent = session.eventAt(input.eventSeq)
      if (inputEvent?.type !== 'user/message' || String(inputEvent.data.id) !== String(input.messageId)) return undefined
      if (inputEvent.data.content.some(block => block.type !== 'text')) return undefined
      const text = inputEvent.data.content.map(block => block.type === 'text' ? block.text : '').join('')
      if (hasExplicitTopicSwitchCue(text)) return undefined
    }
    return utilization
  }

  private readContextUtilization(session: Agent['session'], requireReportedUsage = false): number | undefined {
    let pressure: { readonly contextWindow?: number; readonly pressureTokens?: number; readonly projectedTokens?: number } | undefined
    try {
      pressure = this.ctx.get('sessionProjections')?.snapshot(session, ['contextPressure']).values.contextPressure
    } catch {
      return undefined
    }
    const contextWindow = pressure?.contextWindow
    if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) return undefined
    if (requireReportedUsage) {
      if (typeof pressure?.pressureTokens !== 'number' || !Number.isFinite(pressure.pressureTokens) || pressure.pressureTokens <= 0) {
        return undefined
      }
      const usedTokens = Math.max(pressure.projectedTokens ?? 0, pressure.pressureTokens)
      return usedTokens / contextWindow
    }
    let usedTokens: number
    if (typeof pressure?.projectedTokens === 'number' || typeof pressure?.pressureTokens === 'number') {
      usedTokens = Math.max(pressure.projectedTokens ?? 0, pressure.pressureTokens ?? 0)
    } else {
      usedTokens = 0
      for (const seq of session.surface.nodes) {
        const event = session.eventAt(seq)
        if (event === undefined) continue
        const derived = session.deriveEventMessage(event)
        if (derived !== null) usedTokens += estimateMessage(derived)
      }
    }
    return usedTokens / contextWindow
  }

  /** Debounce post-flush evaluation starts to coalesce back-to-back turns before flushing/calling LLM. */
  private scheduleStart(receipt: SettledTurnReceipt): boolean {
    if (this.debounceMs === 0) return this.start(receipt)
    const key = `${receipt.projectId}/${receipt.mainSessionId}`
    if (this.closing || this.suspendedProjects.has(receipt.projectId) || this.attempts.has(key)) return false
    const previous = this.debouncedTurns.get(key)
    if (previous !== undefined) {
      clearTimeout(previous.timer)
      previous.unbind()
      this.debouncedTurns.delete(key)
    }
    const slot = Promise.withResolvers<void>()
    let entry!: DebouncedTurn
    const unbind = this.admission.bindAttempt(receipt.projectId, receipt.mainSessionId, () => {
      if (this.debouncedTurns.get(key) === entry) this.cancelDebounced(key)
    })
    const timer = setTimeout(() => {
      if (this.debouncedTurns.get(key) !== entry) return
      this.debouncedTurns.delete(key)
      entry.unbind()
      this.start(receipt)
      slot.resolve()
    }, this.debounceMs)
    timer.unref()
    entry = { receipt, timer, unbind, done: slot.promise, resolve: slot.resolve }
    this.debouncedTurns.set(key, entry)
    if (previous !== undefined) previous.resolve()
    return true
  }

  private cancelDebounced(key: string): void {
    const entry = this.debouncedTurns.get(key)
    if (entry === undefined) return
    this.debouncedTurns.delete(key)
    clearTimeout(entry.timer)
    entry.unbind()
    entry.resolve()
  }

  /** Start only an unchanged postflush receipt; never rebase an old fact to a new activity epoch. */
  private start(receipt: SettledTurnReceipt): boolean {
    const { fact, projectId, mainSessionId, header, turn, epoch } = receipt
    const membership = this.ports.current(turn.hostSessionId)
    if (this.closing || this.suspendedProjects.has(projectId) || membership?.project.id !== projectId
      || membership.session.id !== mainSessionId || membership.session.role !== 'main'
      || membership.project.archived || membership.session.archived
      || this.ctx.agents.get(fact.agent.id) !== fact.agent || fact.agent.session.header.id !== header.id
      || fact.agent.session.header.createdAt !== header.createdAt
      || this.latestTurns.get(`${turn.hostSessionId}/${turn.sessionCreatedAt}`) !== turn.turnStartSeq) return false
    const captured = this.admission.capture(projectId, mainSessionId)
    if (captured.epoch !== epoch || captured.hostSessionId !== turn.hostSessionId) return false
    const key = `${projectId}/${mainSessionId}`
    if (this.attempts.has(key)) return false
    const envelope: EvaluationEnvelope = { attemptId: `main-continuity-${randomUUID()}`, projectId,
      mainSessionId, hostSessionId: turn.hostSessionId, header, turn, epoch,
      // This is the first evaluation start. Original retirement may have
      // changed the Store revision, but never the receipt's causal epoch/cut.
      sessionRevision: membership.session.revision, configurationRevision: '', startedAt: Date.now() }
    const abort = new AbortController()
    const attempt: Attempt = { agent: fact.agent, envelope, abort, done: Promise.resolve(), committed: false, settlements: [] }
    this.attempts.set(key, attempt)
    const cancel = (reason: string): void => { this.cancelAttempt(attempt, reason) }
    const unbind = this.admission.bindAttempt(envelope.projectId, envelope.mainSessionId, cancel)
    const timeout = setTimeout(() => this.cancelAttempt(attempt, 'Session manager evaluation timed out.', true), this.timeoutMs)
    attempt.done = this.run(attempt).finally(() => {
      clearTimeout(timeout); unbind()
      if (this.attempts.get(key) !== attempt) return
      this.attempts.delete(key)
      const pending = this.pendingTurns.get(key)
      this.pendingTurns.delete(key)
      if (pending !== undefined) this.scheduleStart(pending)
    })
    // Keep the real rejection for close/suspend, while background work also
    // reports it immediately without creating an unhandled rejection.
    void attempt.done.catch(error => { this.ctx.logger.warn('projects: main continuity settlement failed', error) })
    return true
  }

  private assertValid(attempt: Attempt): void {
    attempt.abort.signal.throwIfAborted()
    const captured = this.admission.capture(attempt.envelope.projectId, attempt.envelope.mainSessionId)
    if (captured.epoch !== attempt.envelope.epoch || captured.hostSessionId !== attempt.envelope.hostSessionId || captured.leases !== 0) throw new Error('Main evaluation became stale.')
  }

  private cancelAttempt(attempt: Attempt, reason: string, afterCommit = false): void {
    if (attempt.abort.signal.aborted || attempt.committed && !afterCommit) return
    attempt.abort.abort(new Error(reason))
  }

  private async run(attempt: Attempt): Promise<void> {
    const { envelope, agent, abort } = attempt
    let outcome = 'failed', detail: string | undefined, decidedAction: string | undefined
    try {
      const member = this.ports.current(String(agent.id))
      if (member === undefined) throw new Error('Current main disappeared.')
      const revision = await this.ports.configuration(agent, member)
      Object.assign(envelope, { configurationRevision: revision })
      this.assertValid(attempt)
      agent.session.append('projects/main-continuity', { envelope, phase: 'evaluation-start' })
      if (!await this.ctx.sessions.flush(agent.session)) throw new Error('Evaluation start flush is unavailable.')
      await waitForMainIdle(agent, abort.signal); this.assertValid(attempt)
      const window = await this.history.managerInput(envelope.projectId, envelope.mainSessionId, envelope.turn, abort.signal)
      this.assertValid(attempt)
      const bot = await this.ports.ensureManager(envelope.projectId)
      this.assertValid(attempt)
      const evaluateManager = () => this.manager.evaluate({ envelope, window, agent: bot, signal: abort.signal,
        onSettlement: settlement => { attempt.settlements.push(settlement) } })
      let decision: SessionManagerDecision
      if (hasProjectObservabilitySink(this.ctx)) {
        const botJob = { kind: 'session-manager' as const, attemptId: envelope.attemptId }
        const unbindBotJob = bindProjectCarrierBotJob(String(bot.id), botJob)
        try {
          decision = await withProjectBotJobContext(botJob, evaluateManager)
        } finally {
          unbindBotJob()
        }
      } else {
        decision = await evaluateManager()
      }
      this.assertValid(attempt)
      decidedAction = decision.decision
      agent.session.append('projects/main-continuity', { envelope, phase: 'decision', decision })
      if (decision.decision === 'keep') { outcome = 'keep'; return }
      const result = await this.requestSwitch(envelope, decision)
      outcome = result.kind
      detail = result.kind === 'committed' ? `current=${result.hostSessionId};activated=${result.activated}` : result.reason
    } catch (error) { outcome = abort.signal.aborted ? 'cancelled' : 'failed'; detail = error instanceof Error ? error.message : String(error) }
    finally {
      // evaluate() may reject cancellation before its original Bot/read owner
      // stops. The same attempt retains that physical responsibility; a fresh
      // receipt cannot enter the manager slot until this join finishes.
      const settlements = await Promise.allSettled(attempt.settlements)
      for (const settled of settlements) if (settled.status === 'rejected') {
        const failure = settled.reason instanceof Error ? settled.reason.message : String(settled.reason)
        if (!abort.signal.aborted) outcome = 'failed'
        if (failure !== detail) detail = `${detail === undefined ? '' : detail + '; '}Manager original settlement: ${failure}`
      }
      this.recordProjectStatus(envelope.projectId, outcome, decidedAction, detail)
      agent.session.append('projects/main-continuity', { envelope, phase: 'settled', outcome, ...(detail === undefined ? {} : { detail }) })
      const recording = this.ctx.sessions.flush(agent.session).then(confirmed => {
        if (!confirmed) throw new Error('Continuity settlement flush is unavailable.')
      }).finally(() => { this.records.delete(recording) })
      this.records.set(recording, envelope.projectId)
      await recording
    }
  }

  /** Consume only a live program-bound attempt; model output cannot select another identity. */
  async requestSwitch(envelope: EvaluationEnvelope, decision: SessionManagerDecision): Promise<MainCarrierSwitchResult> {
    const emitSwitch = (
      outcome: 'committed' | 'stale' | 'failed',
      details?: {
        readonly toSessionId?: string
        readonly prepareMs?: number
        readonly importedTurnCount?: number
        readonly checkpointIncluded?: boolean
        readonly error?: string
      },
    ): void => {
      if (!hasProjectObservabilitySink(this.ctx)) return
      const now = Date.now()
      const continuation = decision.continuation ?? undefined
      emitProjectObservability(this.ctx, {
        kind: 'continuity.switch',
        timestampMs: now,
        ts: now,
        projectId: envelope.projectId,
        fromSessionId: envelope.hostSessionId,
        ...(details?.toSessionId === undefined ? {} : { toSessionId: details.toSessionId }),
        outcome,
        ...(continuation === undefined ? {} : { continuation }),
        ...(details?.prepareMs === undefined ? {} : { prepareMs: details.prepareMs }),
        ...(details?.importedTurnCount === undefined ? {} : { importedTurnCount: details.importedTurnCount }),
        ...(details?.checkpointIncluded === undefined ? {} : { checkpointIncluded: details.checkpointIncluded }),
        ...(details?.error === undefined ? {} : { error: details.error }),
      })
    }
    const attempt = this.attempts.get(`${envelope.projectId}/${envelope.mainSessionId}`)
    if (attempt?.envelope !== envelope || decision.decision !== 'switch') {
      const reason = 'Evaluation no longer owns this main.'
      emitSwitch('stale', { error: reason })
      return { kind: 'stale', reason }
    }
    const switchStartedAtMs = hasProjectObservabilitySink(this.ctx) ? Date.now() : undefined
    let prepared: PreparedMainCarrier | undefined
    let importedTurnCount: number | undefined
    let checkpointIncluded: boolean | undefined
    try {
      this.assertValid(attempt)
      await this.ports.safe(attempt.agent)
      this.assertValid(attempt)
      const window = await this.history.select(envelope.projectId, envelope.mainSessionId, envelope.turn, attempt.abort.signal, {
        continuation: decision.continuation,
      })
      importedTurnCount = window.turns.length
      checkpointIncluded = window.compactionCheckpoint !== undefined
      this.assertValid(attempt)
      prepared = await this.ports.prepare(envelope, attempt.agent, window, attempt.abort.signal, () => this.assertValid(attempt))
      this.assertValid(attempt)
      const member = this.ports.current(envelope.hostSessionId)
      if (member === undefined || await this.ports.configuration(attempt.agent, member) !== envelope.configurationRevision) throw new Error('Main configuration changed during preparation.')
      const assertResponsibilitiesSettled = await this.ports.safe(attempt.agent)
      this.assertValid(attempt)
      const assertPublicationValid = () => { this.assertValid(attempt); assertResponsibilitiesSettled() }
      const actual = prepared
      let activationError: string | undefined
      const result = await this.admission.withPublication(envelope.projectId, envelope.mainSessionId, envelope.epoch, async () => {
        assertPublicationValid()
        try {
          const committed = await this.store.publishMainCarrier({ projectId: envelope.projectId, sessionId: envelope.mainSessionId,
            attemptId: envelope.attemptId, expectedRevision: actual.revision, expectedOldHeader: envelope.header, preparedHeader: actual.header,
            assertValid: assertPublicationValid })
          if (committed.kind !== 'updated') throw new Error('Main publication revision conflicted.')
          actual.revision = committed.session.revision
          attempt.committed = true
        } catch (commitError) {
          let snapshot
          try { snapshot = await this.store.getSnapshot(envelope.projectId) }
          catch {
            this.admission.markUnavailable(envelope.projectId, envelope.mainSessionId)
            attempt.committed = true // Unknown is retained; it must never enter private-root abandonment.
            throw new Error('Main publication result is unknown; dependent routing is unavailable.', { cause: commitError })
          }
          const session = snapshot.sessions.find(row => row.id === envelope.mainSessionId)
          const committed = session?.mainPreparations?.find(row => row.attemptId === envelope.attemptId)
          const current = session?.carriers?.find(row => row.isCurrent)
          if (committed?.state !== 'committed' || committed.toHeader?.id !== actual.header.id
            || committed.toHeader.createdAt !== actual.header.createdAt || current?.header?.id !== actual.header.id
            || current.header.createdAt !== actual.header.createdAt) throw commitError
          actual.revision = session!.revision
          attempt.committed = true
        }
        let lastActivationError: unknown
        let activated = false
        for (let activationAttempt = 0; activationAttempt < 2; activationAttempt += 1) {
          try {
            await this.ports.activate(actual)
            activated = true
            lastActivationError = undefined
            break
          } catch (error) {
            lastActivationError = error
          }
        }
        if (activated) {
          if (attempt.abort.signal.aborted) actual.handle.agent.cancel({ kind: 'user' }, { keepInbox: true })
          return { kind: 'committed' as const, hostSessionId: String(actual.header.id), activated: true }
        }
        activationError = lastActivationError instanceof Error ? lastActivationError.message : String(lastActivationError)
        const logger = (this.ctx as { logger?: { warn?: (...args: unknown[]) => void } }).logger
        if (typeof logger?.warn === 'function') {
          logger.warn(`projects: committed main carrier ${String(actual.header.id)} activation failed after retry`, lastActivationError)
        } else {
          console.warn(`projects: committed main carrier ${String(actual.header.id)} activation failed after retry`, lastActivationError)
        }
        return { kind: 'committed' as const, hostSessionId: String(actual.header.id), activated: false }
      })
      if (result.activated) {
        emitSwitch('committed', {
          toSessionId: result.hostSessionId,
          ...(switchStartedAtMs === undefined ? {} : { prepareMs: Math.max(0, Date.now() - switchStartedAtMs) }),
          ...(importedTurnCount === undefined ? {} : { importedTurnCount }),
          ...(checkpointIncluded === undefined ? {} : { checkpointIncluded }),
        })
      } else {
        emitSwitch('failed', {
          toSessionId: result.hostSessionId,
          ...(switchStartedAtMs === undefined ? {} : { prepareMs: Math.max(0, Date.now() - switchStartedAtMs) }),
          ...(importedTurnCount === undefined ? {} : { importedTurnCount }),
          ...(checkpointIncluded === undefined ? {} : { checkpointIncluded }),
          error: activationError ?? 'Committed main carrier activation failed.',
        })
      }
      return result
    } catch (error) {
      if (prepared !== undefined && !attempt.committed) await this.ports.abandon(envelope, prepared)
      const outcome = attempt.abort.signal.aborted ? 'stale' as const : 'failed' as const
      const reason = error instanceof Error ? error.message : String(error)
      emitSwitch(outcome, {
        ...(prepared === undefined ? {} : { toSessionId: String(prepared.header.id) }),
        ...(switchStartedAtMs === undefined ? {} : { prepareMs: Math.max(0, Date.now() - switchStartedAtMs) }),
        ...(importedTurnCount === undefined ? {} : { importedTurnCount }),
        ...(checkpointIncluded === undefined ? {} : { checkpointIncluded }),
        error: reason,
      })
      return { kind: outcome, reason }
    }
  }

  /** Wait for all pending debounce timers, active evaluations, and settlement flushes. */
  async whenIdle(projectId?: string): Promise<void> {
    for (;;) {
      const pendingDebounces = [...this.debouncedTurns.values()]
        .filter(entry => projectId === undefined || entry.receipt.projectId === projectId)
        .map(entry => entry.done)
      const activeAttempts = [...this.attempts.values()]
        .filter(attempt => projectId === undefined || attempt.envelope.projectId === projectId)
        .map(attempt => attempt.done)
      const activeRecords = [...this.records.entries()]
        .filter(([, owner]) => projectId === undefined || owner === projectId)
        .map(([recording]) => recording)
      const pending = [...pendingDebounces, ...activeAttempts, ...activeRecords]
      if (pending.length === 0) return
      await Promise.allSettled(pending)
    }
  }

  /** Invalidate unpublished work; explicit controls may also stop pending activation without undoing commit. */
  invalidate(projectId: string, mainSessionId: string, reason: string, afterCommit = false): void {
    const key = `${projectId}/${mainSessionId}`
    this.cancelDebounced(key)
    this.pendingTurns.delete(key)
    this.admission.invalidate(projectId, mainSessionId, reason)
    const attempt = this.attempts.get(key)
    if (attempt !== undefined && afterCommit) this.cancelAttempt(attempt, reason, true)
  }

  /** Close admission before independently waiting for actual owner settlement. */
  async close(): Promise<void> {
    this.closing = true
    for (const key of [...this.debouncedTurns.keys()]) this.cancelDebounced(key)
    this.pendingTurns.clear(); this.admission.close()
    for (const attempt of this.attempts.values()) this.cancelAttempt(attempt, 'shutdown', true)
    const settled = await Promise.allSettled([...this.attempts.values()].map(attempt => attempt.done).concat([...this.records.keys()]))
    const failures = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length > 0) throw new AggregateError(failures, 'Main continuity shutdown recording was not confirmed.')
  }

  /** Join this Project's original attempts; no new evaluation is created. */
  async suspend(projectId: string): Promise<void> {
    this.suspendedProjects.add(projectId)
    for (const [key, entry] of [...this.debouncedTurns]) if (entry.receipt.projectId === projectId) this.cancelDebounced(key)
    for (const [key, receipt] of this.pendingTurns) if (receipt.projectId === projectId) this.pendingTurns.delete(key)
    const attempts = [...this.attempts.values()].filter(attempt => attempt.envelope.projectId === projectId)
    for (const attempt of attempts) this.invalidate(projectId, attempt.envelope.mainSessionId, 'project lifecycle', true)
    const recordings = [...this.records].filter(([, owner]) => owner === projectId).map(([recording]) => recording)
    const settled = await Promise.allSettled(attempts.map(attempt => attempt.done).concat(recordings))
    const failures = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length > 0) throw new AggregateError(failures, 'Main continuity suspension recording was not confirmed.')
  }

  /** Reopen only future normal-turn evaluation after the original lifecycle owner releases its cut. */
  resume(projectId: string): void { this.suspendedProjects.delete(projectId) }
}

/** The attempt owns this waiter, not the main's independent activity or writer. */
async function waitForMainIdle(agent: Agent, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const idle = agent.whenIdle()
  let removeAbort = (): void => {}
  const cancelled = new Promise<never>((_resolve, reject) => {
    const abort = (): void => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    removeAbort = () => signal.removeEventListener('abort', abort)
    if (signal.aborted) abort()
  })
  // Both late idle success and failure remain observed without cancelling main.
  try { await Promise.race([idle, cancelled]) }
  finally { removeAbort() }
}
