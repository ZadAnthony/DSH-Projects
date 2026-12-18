import { randomUUID } from 'node:crypto'
import { nativeSourceDigest } from '../shared/native-source-host.ts'
import { validateCurrentSource } from '../memory/memory-store.ts'
import type { MemoryExplicitRequest, MemoryRequestContextSource, MemoryRequestPort, MemoryRequestResult, MemoryWriteResult } from '../memory/memory-types.ts'
import type { ProjectBackgroundBotStatus } from '../public-types.ts'
import { MEMORY_BATCH_CHARACTERS, MEMORY_BATCH_TURNS, cutLocator, memoryCoverage, projectPendingMemory } from './projection.ts'
import { assertMemoryBotState, MemoryBotStateConflictError, mutateMemoryBotState, readMemoryBotState } from './state.ts'
import type {
  FrozenMemoryBatch, MemoryBatchCheck, MemoryBatchInput, MemoryBatchRunResult, MemoryBatchSettlement,
  MemoryBotActivity, MemoryBotCorePort, MemoryBotCut, MemoryBotProject, MemoryBotState, SavedWorkCut,
} from './types.ts'

type DeletionCut = { committed: boolean }
interface BatchRetryState {
  failures: number
  nextRetryAtMs: number
  quarantined: boolean
}
interface PendingCheckTimer {
  timer: ReturnType<typeof setTimeout>
  readonly promise: Promise<MemoryBatchCheck>
  readonly resolve: (value: MemoryBatchCheck | PromiseLike<MemoryBatchCheck>) => void
}
type Handle = {
  tail: Promise<unknown>
  closed: boolean
  deletionCuts: Set<DeletionCut>
  retries: Map<string, BatchRetryState>
  quarantinedExplicit: Set<string>
  lastError?: string
  idleWaiters: number
  activityDebounce?: PendingCheckTimer
  explicitMerge?: PendingCheckTimer
  completion?: Promise<MemoryBatchSettlement>
  active?: { controller: AbortController; completion: Promise<MemoryBatchSettlement> }
}

/** Deterministic poison-pill error on an explicit batch (digest mismatch or unreadable frozen source). */
class DeterministicExplicitBatchError extends Error {}

export interface MemoryBatchRetryPolicy {
  /** Backoff delays (ms) indexed by (consecutiveFailures - 1). Default: [0, 5_000, 15_000, 45_000]. */
  readonly backoffMs?: readonly number[]
  /** Maximum retries after the initial failure before quarantine. Default: 3. */
  readonly maxRetries?: number
  /** Clock source for deterministic backoff scheduling. Default: Date.now. */
  readonly now?: () => number
  /** Project-level debounce delay (ms) for ordinary activity triggers. Default: 2_000. */
  readonly activityDebounceMs?: number
  /** Short merge window (ms) to coalesce back-to-back explicit requests into one batch. Default: 300. */
  readonly explicitMergeMs?: number
}

const DEFAULT_RETRY_BACKOFF_MS: readonly number[] = [0, 5_000, 15_000, 45_000]
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_ACTIVITY_DEBOUNCE_MS = 2_000
const DEFAULT_EXPLICIT_MERGE_MS = 300
const QUARANTINED_BATCHES_MAX = 32

/** 删除准备只拥有本次关闭；已提交责任不会被普通resume解除。 */
export interface MemoryBatchDeletionPreparation {
  readonly drained: Promise<MemoryBatchSettlement | undefined>
  commit(): void
  release(): Promise<{ readonly kind: 'released' } | { readonly kind: 'held'; readonly reason: 'committed' | 'unconfirmed' | 'already-closed' }>
}

/** 只拥有机械队列和单批边界；Agent、模型、用量和项目生命周期仍归core。 */
export class ProjectMemoryBatchOwner implements MemoryRequestPort {
  private readonly handles = new Map<string, Handle>()
  private closing = false
  private readonly backoffMs: readonly number[]
  private readonly maxRetries: number
  private readonly now: () => number
  private readonly activityDebounceMs: number
  private readonly explicitMergeMs: number
  constructor(private readonly core: MemoryBotCorePort, retryPolicy?: MemoryBatchRetryPolicy) {
    this.backoffMs = retryPolicy?.backoffMs ?? DEFAULT_RETRY_BACKOFF_MS
    this.maxRetries = retryPolicy?.maxRetries ?? DEFAULT_MAX_RETRIES
    this.now = retryPolicy?.now ?? Date.now
    const activityDebounceMs = retryPolicy?.activityDebounceMs ?? DEFAULT_ACTIVITY_DEBOUNCE_MS
    const explicitMergeMs = retryPolicy?.explicitMergeMs ?? DEFAULT_EXPLICIT_MERGE_MS
    if (!Number.isSafeInteger(activityDebounceMs) || activityDebounceMs < 0 || activityDebounceMs > 2_147_483_647) {
      throw new Error('Memory activity debounce must be a non-negative platform-supported millisecond integer.')
    }
    if (!Number.isSafeInteger(explicitMergeMs) || explicitMergeMs < 0 || explicitMergeMs > 2_147_483_647) {
      throw new Error('Memory explicit merge window must be a non-negative platform-supported millisecond integer.')
    }
    this.activityDebounceMs = activityDebounceMs
    this.explicitMergeMs = explicitMergeMs
  }

  async activity(projectId: string, activity: MemoryBotActivity): Promise<MemoryBatchCheck> {
    if (!isRealActivity(activity)) return { kind: 'skipped', reason: 'unsupported-activity' }
    const handle = this.handle(projectId)
    if (this.isClosed(handle)) return { kind: 'skipped', reason: 'closed' }
    if (this.activityDebounceMs === 0) return this.check(projectId)
    return this.scheduleActivityCheck(projectId, handle)
  }

  async accept(request: MemoryExplicitRequest, signal?: AbortSignal): Promise<MemoryRequestResult> {
    const handle = this.handle(request.projectId)
    try {
      let checkNow = false
      const result = await this.serial(handle, async (): Promise<MemoryRequestResult> => {
        signal?.throwIfAborted()
        const project = await this.resolve(request.projectId)
        if (this.isClosed(handle)) return { kind: 'unavailable', message: '后台正在关闭，未接收记忆请求。' }
        if (project.archived) { this.core.discardProbe?.(request.projectId); return { kind: 'unavailable', message: '项目已归档，未接收记忆请求。' } }
        const normalized = normalizeRequest(request)
        const frozen = await this.freezeRequest(project, normalized, signal ?? new AbortController().signal)
        signal?.throwIfAborted()
        const requestId = randomUUID()
        // 写入一旦完成，回应accepted；之后不再把工作会话signal传给Bot。
        await this.writeState(project, 'accept', state => {
          if (this.isClosed(handle)) throw new Error('后台正在关闭，未接收记忆请求。')
          state.requests.push({ ...normalized, ...frozen, requestId })
        }, signal)
        checkNow = handle.active === undefined
        if (checkNow && this.explicitMergeMs > 0) this.scheduleExplicitMerge(request.projectId, handle)
        return { kind: 'accepted', requestId }
      })
      if (result.kind === 'accepted' && checkNow && this.explicitMergeMs === 0) await this.check(request.projectId, 'new-explicit')
      return result
    } catch (error) { return { kind: 'failed', message: errorText(error) } }
  }

  /** open/restore仅重建状态；不会读日志、调用模型或补跑。 */
  async restore(projectId: string): Promise<MemoryBotState> {
    this.core.discardProbe?.(projectId)
    const handle = this.handle(projectId)
    return this.serial(handle, async () => {
      handle.retries.clear()
      handle.quarantinedExplicit.clear()
      delete handle.lastError
      const project = await this.resolve(projectId)
      this.core.discardProbe?.(projectId)
      return readMemoryBotState(project.projectDirectory, projectId)
    })
  }

  /** Read durable Memory Bot health status for a project without waking a model or allocating a handle. */
  async readStatus(projectId: string, signal?: AbortSignal): Promise<ProjectBackgroundBotStatus['memoryBot']> {
    signal?.throwIfAborted()
    const project = await this.resolve(projectId)
    signal?.throwIfAborted()
    const state = await readMemoryBotState(project.projectDirectory, projectId)
    signal?.throwIfAborted()
    return formatMemoryBotStatus(state, this.handles.get(projectId))
  }

  /** Clear quarantined Memory Bot batches and skipped cuts, restore retryable explicit requests, then trigger fresh processing. */
  async retryQuarantined(projectId: string, signal?: AbortSignal): Promise<ProjectBackgroundBotStatus['memoryBot']> {
    const handle = this.handle(projectId)
    let restoredExplicitCount = 0
    const status = await this.serial(handle, async () => {
      signal?.throwIfAborted()
      const project = await this.resolve(projectId)
      if (this.isClosed(handle)) throw new Error('后台正在关闭，未重试记忆批次。')
      if (project.archived) throw new Error('项目已归档，未重试记忆批次。')
      const currentState = await readMemoryBotState(project.projectDirectory, projectId)
      signal?.throwIfAborted()
      const activePendingIds = new Set((currentState.pendingBatches ?? []).flatMap(batch => batch.requestIds))
      const freezeSignal = signal ?? new AbortController().signal
      const restoredFrozen = new Map<string, Awaited<ReturnType<ProjectMemoryBatchOwner['freezeRequest']>>>()
      for (const request of currentState.requests) {
        if (request.attempted !== true || activePendingIds.has(request.requestId)) continue
        if (request.frozenOriginal !== undefined && request.frozenContext !== undefined) {
          restoredFrozen.set(request.requestId, {
            source: request.source,
            contextSources: [...request.contextSources],
            frozenOriginal: request.frozenOriginal,
            frozenContext: [...request.frozenContext],
          })
          continue
        }
        try {
          const frozen = await this.freezeRequest(project, request, freezeSignal)
          restoredFrozen.set(request.requestId, frozen)
        } catch (error) {
          if (!signal?.aborted) handle.lastError = errorText(error)
          throw error
        }
      }
      signal?.throwIfAborted()
      let cleared!: MemoryBotState
      await this.writeState(project, 'accept', latest => {
        if (this.isClosed(handle)) throw new Error('后台正在关闭，未重试记忆批次。')
        restoredExplicitCount = 0
        delete latest.quarantinedBatches
        delete latest.skippedCuts
        if (latest.lastResult?.status === 'failed' || latest.lastResult?.status === 'partial') delete latest.lastResult
        if (restoredFrozen.size > 0) {
          const latestActivePendingIds = new Set((latest.pendingBatches ?? []).flatMap(batch => batch.requestIds))
          latest.requests = latest.requests.map(request => {
            if (request.attempted !== true || latestActivePendingIds.has(request.requestId)) return request
            const frozen = restoredFrozen.get(request.requestId)
            if (frozen === undefined) return request
            restoredExplicitCount += 1
            const { attempted: _attempted, ...rest } = request
            return { ...rest, ...frozen }
          })
        }
        cleared = structuredClone(latest)
      }, signal)
      handle.retries.clear()
      handle.quarantinedExplicit.clear()
      delete handle.lastError
      this.core.discardProbe?.(projectId)
      return formatMemoryBotStatus(cleared, handle)
    })
    if (!this.isClosed(handle)) {
      if (restoredExplicitCount > 0) {
        void this.check(projectId, 'activity').catch(() => undefined)
      } else {
        void this.activity(projectId, { kind: 'work-start' }).catch(() => undefined)
      }
    }
    return status
  }

  /** 只等待现有批次与已排队的防抖/合并窗口，不形成活动，也不启动后续批次。 */
  async whenIdle(projectId: string): Promise<MemoryBatchSettlement | undefined> {
    const handle = this.handle(projectId)
    handle.idleWaiters++
    this.syncPendingTimerRefs(handle)
    let result: MemoryBatchSettlement | undefined
    try {
      for (;;) {
        await handle.tail
        const pendingTimer = handle.explicitMerge?.promise ?? handle.activityDebounce?.promise
        if (pendingTimer !== undefined) {
          await pendingTimer
          continue
        }
        const completion = handle.completion
        if (completion === undefined) return result
        result = await completion
        await handle.tail
        if (
          handle.completion === completion
          && handle.active === undefined
          && handle.explicitMerge === undefined
          && handle.activityDebounce === undefined
        ) return result
      }
    } finally {
      handle.idleWaiters--
      this.syncPendingTimerRefs(handle)
    }
  }

  /** core明确解除当前cut之后调用；此操作本身不触发处理。 */
  resume(projectId: string): void { if (!this.closing) this.handle(projectId).closed = false }

  /** 在现有handle上保留本次删除责任；准备、释放本身都不触发批次。 */
  prepareDeletion(projectId: string): MemoryBatchDeletionPreparation {
    this.core.discardProbe?.(projectId)
    const handle = this.handle(projectId)
    const cut: DeletionCut = { committed: false }
    handle.deletionCuts.add(cut)
    this.cancelPendingTimers(handle)
    handle.active?.controller.abort()
    const drained = (async () => {
      await handle.tail
      this.cancelPendingTimers(handle)
      handle.active?.controller.abort()
      this.core.discardProbe?.(projectId)
      return handle.completion
    })()
    void drained.catch((_error: unknown) => { /* 拒绝由删除调用方消费，不丢失关闭责任。 */ })
    let released = false
    let releasing: ReturnType<MemoryBatchDeletionPreparation['release']> | undefined
    return {
      drained,
      commit: () => {
        if (released) throw new Error('记忆删除准备已经释放。')
        cut.committed = true
      },
      release: () => releasing ??= (async () => {
        try { await drained } catch (_error: unknown) { return { kind: 'held' as const, reason: 'unconfirmed' as const } }
        if (cut.committed) return { kind: 'held' as const, reason: 'committed' as const }
        released = true
        handle.deletionCuts.delete(cut)
        return this.isClosed(handle) ? { kind: 'held' as const, reason: 'already-closed' as const } : { kind: 'released' as const }
      })(),
    }
  }

  /** 调用即closed/abort；core须立即并行stop/drain，再共同等待settlement/flush后提交归档/退出。 */
  async suspend(projectId: string, _reason: 'archive' | 'exit'): Promise<MemoryBatchSettlement | undefined> {
    this.core.discardProbe?.(projectId)
    const handle = this.handle(projectId)
    handle.closed = true
    this.cancelPendingTimers(handle)
    handle.active?.controller.abort()
    await handle.tail
    this.cancelPendingTimers(handle)
    handle.active?.controller.abort()
    this.core.discardProbe?.(projectId)
    return handle.completion
  }

  /** 所有项目原批次结算后，统一交回退出失败。 */
  async close(): Promise<void> {
    this.closing = true
    for (const handle of this.handles.values()) this.cancelPendingTimers(handle)
    const settled = await Promise.allSettled([...this.handles.keys()].map(projectId => this.suspend(projectId, 'exit')))
    const failures = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length > 0) throw new AggregateError(failures, '记忆后台退出结算未确认。')
  }

  private scheduleActivityCheck(projectId: string, handle: Handle): Promise<MemoryBatchCheck> {
    const existing = handle.activityDebounce
    if (existing !== undefined) clearTimeout(existing.timer)
    const slot: PendingCheckTimer = existing ?? (() => {
      const deferred = Promise.withResolvers<MemoryBatchCheck>()
      void deferred.promise.catch(() => undefined)
      return { timer: undefined as unknown as ReturnType<typeof setTimeout>, promise: deferred.promise, resolve: deferred.resolve }
    })()
    const timer = setTimeout(() => {
      if (handle.activityDebounce !== slot) return
      const checkPromise = this.check(projectId)
      delete handle.activityDebounce
      slot.resolve(checkPromise)
    }, this.activityDebounceMs)
    if (handle.idleWaiters === 0) timer.unref()
    slot.timer = timer
    handle.activityDebounce = slot
    return slot.promise
  }

  private scheduleExplicitMerge(projectId: string, handle: Handle): void {
    if (this.isClosed(handle)) return
    const existing = handle.explicitMerge
    if (existing !== undefined) clearTimeout(existing.timer)
    const slot: PendingCheckTimer = existing ?? (() => {
      const deferred = Promise.withResolvers<MemoryBatchCheck>()
      void deferred.promise.catch(() => undefined)
      return { timer: undefined as unknown as ReturnType<typeof setTimeout>, promise: deferred.promise, resolve: deferred.resolve }
    })()
    const timer = setTimeout(() => {
      if (handle.explicitMerge !== slot) return
      const checkPromise = this.check(projectId, 'new-explicit')
      delete handle.explicitMerge
      slot.resolve(checkPromise)
    }, this.explicitMergeMs)
    if (handle.idleWaiters === 0) timer.unref()
    slot.timer = timer
    handle.explicitMerge = slot
  }

  private syncPendingTimerRefs(handle: Handle): void {
    const keepAlive = handle.idleWaiters > 0
    for (const pending of [handle.activityDebounce, handle.explicitMerge]) {
      if (pending === undefined) continue
      if (keepAlive) pending.timer.ref()
      else pending.timer.unref()
    }
  }

  private cancelPendingTimers(handle: Handle): void {
    if (handle.activityDebounce !== undefined) {
      const pending = handle.activityDebounce
      delete handle.activityDebounce
      clearTimeout(pending.timer)
      pending.resolve({ kind: 'skipped', reason: 'closed' })
    }
    if (handle.explicitMerge !== undefined) {
      const pending = handle.explicitMerge
      delete handle.explicitMerge
      clearTimeout(pending.timer)
      pending.resolve({ kind: 'skipped', reason: 'closed' })
    }
  }

  private async check(projectId: string, mode: 'activity' | 'new-explicit' = 'activity'): Promise<MemoryBatchCheck> {
    const handle = this.handle(projectId)
    return this.serial(handle, async (): Promise<MemoryBatchCheck> => {
      try {
        if (this.isClosed(handle)) return { kind: 'skipped', reason: 'closed' }
        if (handle.active !== undefined) return { kind: 'skipped', reason: 'busy' }
        const project = await this.resolve(projectId)
        if (project.archived) { this.core.discardProbe?.(projectId); return { kind: 'skipped', reason: 'archived' } }
        const state = await readMemoryBotState(project.projectDirectory, projectId)
        const expectedState = structuredClone(state)
        const freshRequests = state.requests.filter(request => !request.attempted)
        let frozen: FrozenMemoryBatch | undefined
        let pending: MemoryBatchInput['pending'] = { visibleCharacters: 0, completeTurns: 0, messages: [] }
        const batches = state.pendingBatches ??= []
        const now = this.now()
        this.pruneRetries(handle, batches)
        let deferredPending = false
        if (freshRequests.length > 0) {
          frozen = { batchId: randomUUID(), kind: 'explicit', cuts: [], requestIds: freshRequests.map(request => request.requestId),
            coverage: { sources: freshRequests.flatMap(request => [request.source, ...request.contextSources]), digest: nativeSourceDigest(freshRequests.map(request => [request.frozenOriginal, request.frozenContext])) } }
          for (const request of freshRequests) request.attempted = true
          batches.push(frozen)
        } else if (mode === 'activity') {
          const eligibleIndex = batches.findIndex(batch => this.isBatchEligible(handle, batch.batchId, now))
          if (eligibleIndex >= 0) {
            frozen = batches[eligibleIndex]!
            if (eligibleIndex > 0) {
              batches.splice(eligibleIndex, 1)
              batches.unshift(frozen)
            }
          } else if (batches.length > 0) {
            deferredPending = true
            // Only an actively retrying (non-quarantined) ordinary batch blocks creating another ordinary batch.
            if (batches.some(batch => batch.kind !== 'explicit' && !handle.retries.get(batch.batchId)?.quarantined)) {
              return { kind: 'skipped', reason: 'backoff' }
            }
          } else if (handle.quarantinedExplicit.size > 0) {
            deferredPending = true
          }
        }
        if (frozen?.kind !== 'explicit') {
          if (mode === 'new-explicit' && frozen === undefined) return { kind: 'skipped', reason: 'below-threshold' }
          const baseline = ordinaryBaseline(state)
          if (frozen === undefined && this.core.probePendingMemory !== undefined) {
            const candidate = await this.core.probePendingMemory(project, baseline)
            if (candidate.completeTurns < MEMORY_BATCH_TURNS && candidate.visibleCharacters < MEMORY_BATCH_CHARACTERS) {
              return { kind: 'skipped', reason: deferredPending ? 'backoff' : 'below-threshold' }
            }
          }
          // A candidate is never a durable cut. Recompute from exact saved input,
          // including retries whose old frozen range is below the current threshold.
          const saved = this.core.readPendingMemory === undefined ? undefined : await this.core.readPendingMemory(project, baseline, frozen?.cuts, frozen === undefined ? 2 : frozen.projectionVersion ?? 1)
          const cuts = saved === undefined ? await this.core.readSavedCuts(project, frozen?.cuts) : saved.cuts
          if (frozen !== undefined) assertFrozenCuts(frozen, cuts)
          pending = saved?.pending ?? projectPendingMemory(projectId, cuts as readonly SavedWorkCut[], baseline, frozen === undefined ? 2 : frozen.projectionVersion ?? 1)
          const coverage = memoryCoverage(pending)
          if (frozen === undefined) {
            if (pending.completeTurns < MEMORY_BATCH_TURNS && pending.visibleCharacters < MEMORY_BATCH_CHARACTERS) {
              return { kind: 'skipped', reason: deferredPending ? 'backoff' : 'below-threshold' }
            }
            frozen = { batchId: randomUUID(), kind: 'ordinary', projectionVersion: 2, cuts: cuts.filter(cut => !('role' in cut) || cut.role !== 'memory').map(cutLocator), requestIds: [], coverage }
            batches.push(frozen)
          } else if (frozen.coverage !== undefined && frozen.coverage.digest !== coverage.digest) throw new Error('冻结交流的实际内容或范围已变化，未替换原批输入。')
          else frozen.coverage = coverage
        }
        state.frozen = batches[0]
        await this.writeState(project, 'prepare', latest => {
          if (this.isClosed(handle)) throw new Error('后台正在关闭，未提交新记忆批次。')
          assertMemoryBotState(expectedState, latest)
          Object.assign(latest, state)
          if (state.frozen === undefined) delete latest.frozen
        })
        if (this.isClosed(handle)) return { kind: 'skipped', reason: 'closed' }
        if (frozen === undefined) throw new Error('未能确定本批冻结范围。')
        const selected = frozen
        // Keep the narrow projector paused at this frozen cut. A successful
        // processed update can compact it before reading only the new suffix.
        const controller = new AbortController()
        // completion内部先yield，active在任何异步读取/runner调用前即已登记。
        const completion = Promise.resolve().then(async () => {
          let settlement: MemoryBatchSettlement
          let deterministicFailure = false
          try {
            controller.signal.throwIfAborted()
            const requests: MemoryBatchInput['requests'][number][] = []
            for (const request of state.requests.filter(request => selected.requestIds.includes(request.requestId))) {
              if (request.frozenOriginal === undefined || request.frozenContext === undefined) throw new DeterministicExplicitBatchError('旧请求缺少可确定的冻结内容，未改用当前版本。')
              const original = await this.readFrozenSource(project, request.frozenOriginal, controller.signal)
              if (original.projectId !== projectId || !original.readable || !original.isUserDecision) throw new DeterministicExplicitBatchError('明确请求的原用户消息当前不可读或不属于该项目。')
              const context: MemoryBatchInput['requests'][number]['context'][number][] = []
              for (const frozenSource of request.frozenContext) {
                const source = frozenSource.source
                const value = await this.readFrozenSource(project, frozenSource, controller.signal)
                if (value.projectId !== projectId || !value.readable) throw new DeterministicExplicitBatchError('明确请求必要前文当前不可读或不属于该项目。')
                context.push({ source, value })
              }
              requests.push({ request, original, context })
            }
            controller.signal.throwIfAborted()
            const outcome = await this.core.runFrozenBatch(project, { frozen: selected, pending, requests }, controller.signal)
            try {
              await this.core.validateFrozenSources?.(project, selected.cuts, controller.signal)
              settlement = settleOutcome(selected, outcome, requests.map(item => item.request.requestId))
            } catch (error) {
              // Keep already effective writes visible, but do not advance a
              // frozen range whose source was revoked while the run settled.
              const failed = { ...outcome, processing: outcome.writes.length > 0 ? 'partial' as const : 'failed' as const, completedRequestIds: [] }
              settlement = { ...settleOutcome(selected, failed, requests.map(item => item.request.requestId)),
                ...(controller.signal.aborted ? { status: 'interrupted' as const } : {}), error: errorText(error) }
            }
          } catch (error) {
            if (!controller.signal.aborted && error instanceof DeterministicExplicitBatchError) deterministicFailure = true
            settlement = { batchId: selected.batchId, status: controller.signal.aborted ? 'interrupted' : 'failed', changes: [], error: errorText(error) }
          }
          await this.serial(handle, async () => {
            const nextFailures = (handle.retries.get(selected.batchId)?.failures ?? 0) + 1
            const isExplicit = selected.kind === 'explicit'
            const quarantiningOrdinary = settlement.status !== 'completed'
              && settlement.status !== 'interrupted'
              && !isExplicit
              && nextFailures > this.maxRetries
            const quarantiningExplicit = settlement.status !== 'completed'
              && settlement.status !== 'interrupted'
              && isExplicit
              && (deterministicFailure || nextFailures > this.maxRetries)
            if (quarantiningExplicit && settlement.error === undefined) {
              settlement = { ...settlement, error: `明确记忆批次连续失败 ${nextFailures} 次已隔离，不再自动重试。` }
            }
            // busy期间accept可能追加请求，必须重读，不能用启动前state覆盖。
            const effect = await this.writeState(project, 'settlement', latest => {
              const retained = latest.pendingBatches?.find(batch => batch.batchId === selected.batchId)
              if (retained === undefined) throw new MemoryBotStateConflictError()
              assertMemoryBotState(selected, retained)
              const completed = new Set(settlement.outcome?.completedRequestIds.filter(id => selected.requestIds.includes(id)) ?? [])
              latest.requests = latest.requests.filter(request => !completed.has(request.requestId))
              latest.lastResult = {
                batchId: selected.batchId, status: settlement.status, nativeReason: settlement.outcome?.nativeReason ?? settlement.status,
                writes: settlement.outcome?.writes.map(({ result }) => writeFact(result)) ?? [], completedRequestIds: [...completed],
              }
              let outcomeEffect: { kind: 'completed'; baseline: MemoryBotCut[] } | { kind: 'quarantined-ordinary' } | { kind: 'quarantined-explicit' } | undefined
              if (settlement.status === 'completed') {
                const processed = new Map(latest.processed.map(cut => [cut.hostSessionId, cut]))
                if (selected.kind !== 'explicit') for (const cut of selected.cuts) {
                  if ((processed.get(cut.hostSessionId)?.endSeq ?? -1) > cut.endSeq) throw new MemoryBotStateConflictError()
                  processed.set(cut.hostSessionId, cutLocator(cut))
                }
                latest.processed = [...processed.values()]
                if (latest.skippedCuts !== undefined) {
                  const remainingSkipped = latest.skippedCuts.filter(cut => cut.endSeq > (processed.get(cut.hostSessionId)?.endSeq ?? -1))
                  if (remainingSkipped.length > 0) latest.skippedCuts = remainingSkipped
                  else delete latest.skippedCuts
                }
                latest.pendingBatches = latest.pendingBatches!.filter(batch => batch.batchId !== selected.batchId)
                if (selected.kind !== 'explicit') outcomeEffect = { kind: 'completed', baseline: ordinaryBaseline(latest) }
              } else if (quarantiningOrdinary) {
                // Park the poisoned ordinary batch out of pendingBatches so it cannot deadlock
                // future ordinary turns or endlessly re-poison after restart.
                latest.pendingBatches = latest.pendingBatches!.filter(batch => batch.batchId !== selected.batchId)
                latest.skippedCuts = mergeCuts(latest.skippedCuts ?? [], selected.cuts)
                const quarantined = latest.quarantinedBatches ?? []
                quarantined.push({
                  batchId: selected.batchId,
                  kind: 'ordinary',
                  cuts: selected.cuts.map(cutLocator),
                  requestIds: [...selected.requestIds],
                  quarantinedAt: new Date(this.now()).toISOString(),
                  failures: nextFailures,
                  ...(settlement.error === undefined ? {} : { error: settlement.error }),
                })
                if (quarantined.length > QUARANTINED_BATCHES_MAX) quarantined.splice(0, quarantined.length - QUARANTINED_BATCHES_MAX)
                latest.quarantinedBatches = quarantined
                outcomeEffect = { kind: 'quarantined-ordinary' }
              } else if (quarantiningExplicit) {
                // Durably quarantine poisoned explicit batches out of pendingBatches so they never
                // infinitely re-fail across restarts, and drop their dead attempted requests (and
                // large frozenOriginal/frozenContext payloads) once recorded in quarantinedBatches.
                const poisonedIds = selected.requestIds.filter(id => !completed.has(id))
                const poisonedSet = new Set(poisonedIds)
                latest.pendingBatches = latest.pendingBatches!.filter(batch => batch.batchId !== selected.batchId)
                // Strip heavy frozenOriginal/frozenContext payloads off quarantined explicit requests
                // while retaining lightweight request receipts (bounded to QUARANTINED_BATCHES_MAX).
                latest.requests = latest.requests.map(request => {
                  if (!poisonedSet.has(request.requestId)) return request
                  const { frozenOriginal: _orig, frozenContext: _ctx, ...trimmed } = request
                  return { ...trimmed, attempted: true }
                })
                const activePendingIds = new Set(latest.pendingBatches.flatMap(batch => batch.requestIds))
                const orphanedAttempted = latest.requests.filter(request => request.attempted === true && !activePendingIds.has(request.requestId))
                if (orphanedAttempted.length > QUARANTINED_BATCHES_MAX) {
                  const drop = new Set(orphanedAttempted.slice(0, orphanedAttempted.length - QUARANTINED_BATCHES_MAX).map(r => r.requestId))
                  latest.requests = latest.requests.filter(request => !drop.has(request.requestId))
                }
                const quarantined = latest.quarantinedBatches ?? []
                quarantined.push({
                  batchId: selected.batchId,
                  kind: 'explicit',
                  cuts: [],
                  requestIds: poisonedIds.length > 0 ? poisonedIds : [...selected.requestIds],
                  quarantinedAt: new Date(this.now()).toISOString(),
                  failures: nextFailures,
                  ...(settlement.error === undefined ? {} : { error: settlement.error }),
                })
                if (quarantined.length > QUARANTINED_BATCHES_MAX) quarantined.splice(0, quarantined.length - QUARANTINED_BATCHES_MAX)
                latest.quarantinedBatches = quarantined
                outcomeEffect = { kind: 'quarantined-explicit' }
              }
              latest.frozen = latest.pendingBatches?.[0]
              if (latest.frozen === undefined) delete latest.frozen
              return outcomeEffect
            })
            const settlementError = settlement.error ?? settlement.outcome?.writes
              .map(item => item.result)
              .findLast((result): result is Extract<MemoryWriteResult, { message: string }> => 'message' in result)?.message
            if (settlement.status === 'completed') delete handle.lastError
            else if (settlementError !== undefined) handle.lastError = settlementError
            else delete handle.lastError
            if (effect?.kind === 'quarantined-ordinary') {
              handle.retries.delete(selected.batchId)
              try { this.core.discardProbe?.(projectId) } catch { /* Cache cleanup cannot revoke a committed result. */ }
            } else if (effect?.kind === 'quarantined-explicit') {
              handle.retries.delete(selected.batchId)
              handle.quarantinedExplicit.add(selected.batchId)
            } else {
              this.recordRetryOutcome(handle, selected.batchId, settlement.status)
              if (effect?.kind === 'completed') {
                try { await this.core.advanceProcessed?.(projectId, effect.baseline) }
                catch {
                  // Persistence already confirmed the business result. A failed
                  // disposable fold is rebuilt later instead of failing settlement.
                  try { this.core.discardProbe?.(projectId) } catch { /* Cache cleanup cannot revoke a committed result. */ }
                }
              }
            }
          })
          if (handle.active?.controller === controller) delete handle.active
          this.core.settled?.(projectId, settlement)
          // Only never-attempted accepted requests continue. Failed ranges and ordinary backlog stay cold.
          void this.check(projectId, 'new-explicit')
          return settlement
        }).finally(() => { if (handle.active?.controller === controller) delete handle.active })
        // 持久失败仍由completion拒绝表达，不能假报已停止/已保存；防止未订阅调用的未处理拒绝。
        void completion.catch(() => undefined)
        if (handle.activityDebounce !== undefined) {
          const staleActivity = handle.activityDebounce
          delete handle.activityDebounce
          clearTimeout(staleActivity.timer)
          staleActivity.resolve({ kind: 'skipped', reason: 'busy' })
        }
        handle.completion = completion
        handle.active = { controller, completion }
        return { kind: 'started', batchId: selected.batchId, completion }
      } catch (error) {
        const message = errorText(error)
        handle.lastError = message
        this.core.discardProbe?.(projectId)
        return { kind: 'failed', message }
      }
    })
  }

  private writeState<T>(project: MemoryBotProject, purpose: 'accept' | 'prepare' | 'settlement', transform: (latest: MemoryBotState) => T, signal?: AbortSignal): Promise<T> {
    return this.core.withStateWrite === undefined ? mutateMemoryBotState(project.projectDirectory, project.projectId, transform, signal)
      : this.core.withStateWrite(project, purpose, transform, signal)
  }

  private async freezeRequest(project: MemoryBotProject, request: MemoryExplicitRequest, signal: AbortSignal) {
    const freeze = async (source: MemoryRequestContextSource, original = false) => {
      const pinned = this.core.pinSource === undefined ? { source, value: await this.core.readSource(project, source, signal) }
        : await this.core.pinSource(project, source, signal)
      if (pinned.value.projectId !== project.projectId || !pinned.value.readable) throw new Error(pinned.value.reason ?? '请求原文或必要上下文不可读。')
      if (original && !pinned.value.isUserDecision) throw new Error('明确记忆请求必须来自原用户消息。')
      return { source: pinned.source, digest: nativeSourceDigest(pinned.value) }
    }
    const frozenOriginal = await freeze(request.source, true)
    const frozenContext = []
    for (const source of request.contextSources) frozenContext.push(await freeze(source))
    return { source: frozenOriginal.source as MemoryExplicitRequest['source'], contextSources: frozenContext.map(item => item.source), frozenOriginal, frozenContext }
  }

  private async readFrozenSource(project: MemoryBotProject, frozen: NonNullable<import('./types.ts').QueuedMemoryRequest['frozenOriginal']>, signal: AbortSignal) {
    const value = await this.core.readSource(project, frozen.source, signal)
    if (nativeSourceDigest(value) !== frozen.digest) throw new DeterministicExplicitBatchError('冻结来源的版本、内容或范围已变化，保留原请求未完成。')
    return value
  }

  private async resolve(projectId: string): Promise<MemoryBotProject> {
    const project = await this.core.resolveProject(projectId)
    if (project.projectId !== projectId) throw new Error('core返回了另一项目的归属。')
    return project
  }

  private isClosed(handle: Handle): boolean { return handle.closed || this.closing || handle.deletionCuts.size > 0 }

  private handle(projectId: string): Handle {
    let handle = this.handles.get(projectId)
    if (handle === undefined) { handle = { tail: Promise.resolve(), closed: false, deletionCuts: new Set(), retries: new Map(), quarantinedExplicit: new Set(), idleWaiters: 0 }; this.handles.set(projectId, handle) }
    return handle
  }

  private isBatchEligible(handle: Handle, batchId: string, now: number): boolean {
    const retry = handle.retries.get(batchId)
    if (retry === undefined) return true
    if (retry.quarantined) return false
    return now >= retry.nextRetryAtMs
  }

  private recordRetryOutcome(handle: Handle, batchId: string, status: MemoryBatchSettlement['status']): void {
    if (status === 'completed') {
      handle.retries.delete(batchId)
      return
    }
    if (status === 'interrupted') return
    const previous = handle.retries.get(batchId)
    const failures = (previous?.failures ?? 0) + 1
    const quarantined = failures > this.maxRetries
    const delay = this.backoffMs[Math.min(failures - 1, this.backoffMs.length - 1)] ?? 0
    handle.retries.set(batchId, {
      failures,
      nextRetryAtMs: quarantined ? Number.POSITIVE_INFINITY : this.now() + delay,
      quarantined,
    })
  }

  private pruneRetries(handle: Handle, batches: readonly FrozenMemoryBatch[]): void {
    if (handle.retries.size === 0) return
    const activeIds = new Set(batches.map(batch => batch.batchId))
    for (const batchId of handle.retries.keys()) {
      if (!activeIds.has(batchId)) handle.retries.delete(batchId)
    }
  }

  private serial<T>(handle: Handle, operation: () => Promise<T>): Promise<T> {
    const result = handle.tail.then(operation)
    handle.tail = result.then(() => undefined, () => undefined)
    return result
  }
}

function mergeCuts(existing: readonly MemoryBotCut[], incoming: readonly MemoryBotCut[]): MemoryBotCut[] {
  const merged = new Map(existing.map(cut => [cut.hostSessionId, cutLocator(cut)]))
  for (const cut of incoming) {
    const previous = merged.get(cut.hostSessionId)
    if (previous === undefined || cut.endSeq >= previous.endSeq) merged.set(cut.hostSessionId, cutLocator(cut))
  }
  return [...merged.values()]
}

function ordinaryBaseline(state: Pick<MemoryBotState, 'processed' | 'skippedCuts'>): MemoryBotCut[] {
  return state.skippedCuts === undefined || state.skippedCuts.length === 0
    ? state.processed.map(cutLocator)
    : mergeCuts(state.processed, state.skippedCuts)
}

function isRealActivity(activity: MemoryBotActivity): boolean {
  return activity.kind === 'work-start' || activity.kind === 'visible-progress' || activity.kind === 'natural-end'
    || (activity.kind === 'tool-completed' && activity.canceled !== true)
}

function assertFrozenCuts(frozen: FrozenMemoryBatch, cuts: readonly import('./types.ts').MemoryBotCut[]): void {
  const work = cuts.filter(cut => !('role' in cut) || cut.role !== 'memory')
  if (work.length !== frozen.cuts.length || frozen.cuts.some(expected => !work.some(cut => cut.sessionId === expected.sessionId
    && cut.hostSessionId === expected.hostSessionId && cut.endSeq === expected.endSeq))) throw new Error('core没有返回冻结的原始日志cut。')
}

function normalizeRequest(request: MemoryExplicitRequest): MemoryExplicitRequest {
  if (!['remember', 'correct', 'withdraw'].includes(request.operation) || typeof request.projectId !== 'string' || request.projectId.length === 0) throw new Error('记忆请求格式不可读。')
  const source = normalizeSource(request.source)
  if (source.kind !== 'message' && source.kind !== 'native-event') throw new Error('明确请求需要原用户消息定位。')
  if (request.memoryId !== undefined && (typeof request.memoryId !== 'string' || request.memoryId.length === 0)) throw new Error('记忆主题ID不可读。')
  return { projectId: request.projectId, operation: request.operation, source,
    ...(request.memoryId === undefined ? {} : { memoryId: request.memoryId }), contextSources: request.contextSources.map(normalizeSource) }
}

function normalizeSource(source: MemoryRequestContextSource): MemoryRequestContextSource {
  const value = validateCurrentSource(source)
  if (value.kind === 'settings') throw new Error('请求不能自报设置来源。')
  return value
}

function hasUnresolvedWrite(writes: MemoryBatchRunResult['writes']): boolean {
  for (let i = 0; i < writes.length; i++) {
    const { result, previousMemoryId } = writes[i]!
    if (result.kind === 'saved' || result.kind === 'withdrawn') continue
    if (result.kind !== 'conflict' && result.kind !== 'failed') return true
    const targetId = previousMemoryId ?? (result.kind === 'conflict' ? result.current?.id : undefined)
    const recovered = writes.slice(i + 1).some(later => {
      if (later.result.kind === 'saved') {
        return targetId === undefined || later.result.memory.id === targetId || later.previousMemoryId === targetId
      }
      if (later.result.kind === 'withdrawn') {
        return targetId === undefined || later.result.id === targetId || later.previousMemoryId === targetId
      }
      return false
    })
    if (!recovered) return true
  }
  return false
}

function settleOutcome(frozen: FrozenMemoryBatch, outcome: MemoryBatchRunResult, requestIds: readonly string[]): MemoryBatchSettlement {
  const incompleteWrite = hasUnresolvedWrite(outcome.writes)
  const complete = outcome.nativeReason === 'completed' && outcome.processing === 'complete' && !incompleteWrite
    && requestIds.every(id => outcome.completedRequestIds.includes(id))
  const interrupted = outcome.nativeReason === 'aborted' || outcome.nativeReason === 'interrupted'
  const status: MemoryBatchSettlement['status'] = complete ? 'completed' : interrupted ? 'interrupted'
    : outcome.processing === 'partial' || outcome.writes.some(({ result }) => result.kind === 'saved' || result.kind === 'withdrawn' || result.kind === 'partial') ? 'partial' : 'failed'
  return { batchId: frozen.batchId, status, outcome, changes: complete ? outcome.writes.flatMap(({ result, previousMemoryId }) => {
    if (result.kind === 'saved') return [{ kind: previousMemoryId === undefined ? 'added' as const : 'updated' as const, memoryId: result.memory.id }]
    if (result.kind === 'withdrawn') return [{ kind: 'updated' as const, memoryId: result.id }]
    return []
  }) : [] }
}

function writeFact(result: MemoryBatchRunResult['writes'][number]['result']): NonNullable<MemoryBotState['lastResult']>['writes'][number] {
  if (result.kind === 'saved') return { kind: result.kind, id: result.memory.id, revision: result.memory.revision }
  if ('id' in result) return { kind: result.kind, id: result.id }
  return { kind: result.kind }
}

function errorText(error: unknown): string { return error instanceof Error ? error.message : '记忆批处理失败。' }

function formatMemoryBotStatus(state: MemoryBotState, handle?: Handle): ProjectBackgroundBotStatus['memoryBot'] {
  const quarantinedBatches = (state.quarantinedBatches ?? []).map(item => ({
    batchId: item.batchId,
    kind: item.kind,
    quarantinedAt: item.quarantinedAt,
    failures: item.failures,
    ...(item.error === undefined ? {} : { error: item.error }),
  }))
  const lastStatus = state.lastResult?.status
  const matchingQuarantinedError = state.lastResult === undefined
    ? undefined
    : quarantinedBatches.findLast(item => item.batchId === state.lastResult?.batchId && item.error !== undefined)?.error
  const lastError = handle?.lastError
    ?? (lastStatus === 'completed'
      ? undefined
      : (matchingQuarantinedError ?? quarantinedBatches.findLast(item => item.error !== undefined)?.error))
  return {
    ...(lastStatus === undefined ? {} : { lastStatus }),
    ...(lastError === undefined ? {} : { lastError }),
    pendingBatchCount: state.pendingBatches?.length ?? 0,
    quarantinedBatches,
  }
}
