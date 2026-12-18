import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import ToolsService, {
  ToolArgsError,
  ToolNotFoundError,
  ToolRegistryUnavailableError,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ToolBatchInput,
  type ToolBatchResult,
  type ToolDefinition,
  type ToolExecution,
  type ToolExecutionInput,
  type ToolExecutionToken,
  type ToolRegistry,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import {
  DEFAULT_MAX_PARALLEL_TOOL_CALLS,
  ToolExecutionPipeline,
  executeToolBatch,
  type ScheduledToolPreparation,
} from '@deepseek-ai/dsh-tools/pipeline'
import type {} from '@deepseek-ai/dsh-tool-registry-ptc/types'
import type { Context } from '@deepseek-ai/cordis'
import { scopeChainOf, scopeOf, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import { snapshotJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ToolInvocationSource } from '../../communication/invocation-source.ts'
import type { ProjectInvocationPort } from '../project-ports.ts'
import type { ProjectDriverPersistence } from '../request/dispatch.ts'
import { appendProjectRecording, flushProjectRecording } from '../recording/index.ts'
import type { ProjectExecutionIdentity } from '../recording/events.ts'
import { emitProjectObservability, hasProjectObservabilitySink } from '../observability.ts'
import { ProjectSessionPersistence } from '../persistence/index.ts'
import { executeProjectToolBatch } from './batch.ts'
import {
  PROJECT_STREAM_TOOL_BATCH,
  isProjectStreamingToolBatch,
  type ProjectStreamingToolBatchInput,
  type ProjectStreamingToolBatchResult,
} from './protocol.ts'

interface Binding {
  agent: Agent
  callSeq: number
  persistence: ProjectDriverPersistence
  projectId?: string
  logicalSessionId?: string
  role?: 'work' | 'memory' | 'manager'
  turn?: number
  step?: number
  requestId?: string
}
interface ReservationHold {
  readonly kind: 'render' | 'commit'
  remaining: number
  readonly state: PayloadBackpressureState
}
interface Invocation extends Binding {
  invocationId: string; parentInvocationId?: string
  startedAtMs: number
  source: ToolInvocationSource
  nestedStarts: Map<string, SessionEvent<'tool/ptc-dispatch-start'>[]>
  lastPayloadBytes: number
  readonly reservations: Set<ReservationHold>
}
const scheduled = new AsyncLocalStorage<Binding>()
const activeBody = new AsyncLocalStorage<Invocation>()
const activeOutput = new AsyncLocalStorage<{ exec: Readonly<ToolExecution>; invocation: Invocation }>()
const invocations = new Map<ToolExecutionToken, Invocation>()
const invocationSources = new WeakMap<object, ToolInvocationSource>()

/** The just-appended call identity is carried through native synchronous token creation. */
export function withProjectToolCall<T>(binding: Binding, operation: () => T): T {
  return scheduled.run(binding, operation)
}
export function bindProjectToolToken(exec: Readonly<ToolExecution>): void {
  if (invocations.has(exec.token)) return
  const parent = exec.parent === undefined ? undefined : invocations.get(exec.parent.token)
  const binding = parent ?? scheduled.getStore()
  if (!binding || exec.agent !== binding.agent) return
  let callSeq = binding.callSeq
  if (exec.parent !== undefined) {
    // A native PTC start is captured at append, under the enclosing body's async
    // context. Consume that exact event, never search the journal by callId.
    const queue = parent?.nestedStarts.get(String(exec.callId))
    const start = queue?.shift()
    if (!start || start.data.rootCallId !== exec.rootCallId || start.data.name !== exec.name) {
      const error = new Error('Project nested tool is missing its just-appended native dispatch start')
      binding.persistence.fail(error)
      throw error
    }
    if (queue?.length === 0) parent?.nestedStarts.delete(String(exec.callId))
    callSeq = start.seq
  }
  const source: ToolInvocationSource = Object.freeze({
    sessionId: binding.agent.session.id,
    sessionCreatedAt: binding.agent.session.header.createdAt,
    startEventSeq: callSeq as SessionSeq,
    callId: exec.callId,
    rootCallId: exec.rootCallId,
  })
  invocations.set(exec.token, {
    ...binding, callSeq, source, invocationId: randomUUID(), startedAtMs: Date.now(), nestedStarts: new Map(),
    lastPayloadBytes: 0, reservations: new Set(),
    ...parent ? { parentInvocationId: parent.invocationId } : {},
  })
  invocationSources.set(exec, source)
}
export function releaseProjectToolToken(token: ToolExecutionToken): void {
  const invocation = invocations.get(token)
  if (invocation !== undefined && invocation.reservations.size > 0) {
    releaseInvocationReservations(invocation)
  }
  invocations.delete(token)
}
export const projectInvocationPort: ProjectInvocationPort = Object.freeze({
  get(exec: Readonly<ToolExecution>): ToolInvocationSource | undefined { return invocationSources.get(exec) ?? invocations.get(exec.token)?.source },
})
function identity(exec: Readonly<ToolExecution>, invocation: Invocation): ProjectExecutionIdentity {
  return {
    startEventSeq: invocation.source.startEventSeq, callId: String(exec.callId), rootCallId: String(exec.rootCallId),
    name: exec.name, invocationId: invocation.invocationId,
    ...invocation.parentInvocationId ? { parentInvocationId: invocation.parentInvocationId } : {},
  }
}
function snapshot(value: unknown): JsonValue {
  const detached = snapshotJsonValue(value)
  if (detached === undefined) throw new TypeError('Project original tool fact must be losslessly JSON-serializable')
  return detached as JsonValue
}
function requireInvocation(exec: Readonly<ToolExecution>): Invocation {
  bindProjectToolToken(exec)
  const invocation = invocations.get(exec.token)
  if (!invocation) throw new Error('Project tool invocation is missing its actual call/start binding')
  invocation.persistence.assertHealthy()
  return invocation
}

interface PayloadBackpressureState {
  reservedBytes: number
  readonly waiters: Array<() => void>
}

const payloadBackpressure = new WeakMap<object, PayloadBackpressureState>()

function backpressureStateFor(store: ProjectSessionPersistence): PayloadBackpressureState {
  const key = store.backpressureOwner
  let state = payloadBackpressure.get(key)
  if (state === undefined) { state = { reservedBytes: 0, waiters: [] }; payloadBackpressure.set(key, state) }
  return state
}

function recordedPayloadBytes(event: SessionEvent): number {
  return (event.data as { payload?: { bytes?: number } } | undefined)?.payload?.bytes ?? 0
}

function invocationReservedBytes(invocation: Invocation | undefined): number {
  if (invocation === undefined) return 0
  let total = 0
  for (const hold of invocation.reservations) total += hold.remaining
  return total
}

function createReservationHold(
  state: PayloadBackpressureState,
  kind: 'render' | 'commit',
  bytes: number,
  invocation: Invocation | undefined,
): ReservationHold {
  const hold: ReservationHold = { kind, remaining: bytes, state }
  state.reservedBytes += bytes
  invocation?.reservations.add(hold)
  return hold
}

function releaseReservationHold(hold: ReservationHold, invocation: Invocation | undefined): void {
  const bytes = hold.remaining
  if (bytes <= 0) return
  hold.remaining = 0
  invocation?.reservations.delete(hold)
  hold.state.reservedBytes = Math.max(0, hold.state.reservedBytes - bytes)
  if (hold.state.waiters.length > 0) {
    const pending = hold.state.waiters.splice(0)
    for (const wake of pending) wake()
  }
}

function releaseInvocationReservations(invocation: Invocation, kind?: 'render' | 'commit'): void {
  if (invocation.reservations.size === 0) return
  for (const hold of [...invocation.reservations]) {
    if (kind !== undefined && hold.kind !== kind) continue
    releaseReservationHold(hold, invocation)
  }
}

/** Read-only diagnostic for current reserved payload backpressure bytes on a persistence owner. */
export function projectPayloadReservedBytes(persistence: unknown): number {
  if (!(persistence instanceof ProjectSessionPersistence)) return 0
  return payloadBackpressure.get(persistence.backpressureOwner)?.reservedBytes ?? 0
}

/** O(1) pressure check before batch.ts commits the next slot's synchronous canonical/final staging. */
export function needsProjectCommitBackpressure(agent: Agent, exec: Readonly<ToolExecution>): boolean {
  const persistence = agent.ctx.get('sessionPersistence')
  if (!(persistence instanceof ProjectSessionPersistence)) return false
  const { pendingBytes, maxPendingBytes } = persistence.payloadQueueBudget()
  const reserved = payloadBackpressure.get(persistence.backpressureOwner)?.reservedBytes ?? 0
  if (pendingBytes === 0 && reserved === 0) return false
  const invocation = invocations.get(exec.token)
  const projectedCanonical = (invocation?.lastPayloadBytes ?? 0) * 2
  return pendingBytes + reserved >= Math.floor(maxPendingBytes / 4)
    || pendingBytes + reserved + projectedCanonical > Math.floor(maxPendingBytes / 2)
}

/**
 * Drain prior committed/in-flight payloads and atomically reserve commit headroom
 * so a parallel slot's `output.render()` cannot interleave across microtasks
 * while `pipeline.complete()` stages canonical/final payloads.
 */
export async function acquireProjectCommitReservation(
  agent: Agent,
  exec: Readonly<ToolExecution>,
  flushPrior: () => Promise<void>,
): Promise<() => void> {
  const store = agent.ctx.get('sessionPersistence')
  if (!(store instanceof ProjectSessionPersistence)) return () => {}
  const invocation = invocations.get(exec.token)
  const projectedCommit = Math.max(0, (invocation?.lastPayloadBytes ?? 0) * 3)
  if (projectedCommit <= 0) {
    await ensureProjectCommitHeadroom(agent, exec, flushPrior)
    return () => {}
  }
  const state = backpressureStateFor(store)
  let hold: ReservationHold | undefined
  const tryReserve = (): boolean => {
    const { pendingBytes, maxPendingBytes } = store.payloadQueueBudget()
    const ownReserved = invocationReservedBytes(invocation)
    const otherReserved = Math.max(0, state.reservedBytes - ownReserved)
    const threshold = Math.floor(maxPendingBytes / 2)
    if ((pendingBytes === 0 && otherReserved === 0)
      || pendingBytes + otherReserved + projectedCommit <= threshold) {
      hold = createReservationHold(state, 'commit', projectedCommit, invocation)
      return true
    }
    return false
  }
  while (!tryReserve()) {
    const { carrierPendingBytes } = store.payloadQueueBudget(agent.session.id)
    const ownReserved = invocationReservedBytes(invocation)
    const otherReserved = Math.max(0, state.reservedBytes - ownReserved)
    if (carrierPendingBytes > 0) {
      const beforeSeq = Number(agent.session.seq)
      await flushPrior()
      const after = store.payloadQueueBudget(agent.session.id)
      if (after.carrierPendingBytes >= carrierPendingBytes && Number(agent.session.seq) === beforeSeq) {
        if (!tryReserve()) {
          hold = createReservationHold(state, 'commit', projectedCommit, invocation)
        }
        break
      }
    } else if (otherReserved > 0) {
      await new Promise<void>(resolve => { state.waiters.push(resolve) })
    } else {
      hold = createReservationHold(state, 'commit', projectedCommit, invocation)
      break
    }
  }
  const activeHold = hold!
  return () => {
    releaseReservationHold(activeHold, invocation)
  }
}

/** Drain prior committed/in-flight payloads before a slot's synchronous canonical/final staging. */
export async function ensureProjectCommitHeadroom(
  agent: Agent,
  exec: Readonly<ToolExecution>,
  flushPrior: () => Promise<void>,
): Promise<void> {
  const store = agent.ctx.get('sessionPersistence')
  if (!(store instanceof ProjectSessionPersistence)) return
  const state = backpressureStateFor(store)
  while (needsProjectCommitBackpressure(agent, exec)) {
    const { carrierPendingBytes } = store.payloadQueueBudget(agent.session.id)
    if (carrierPendingBytes > 0) {
      const beforeSeq = Number(agent.session.seq)
      await flushPrior()
      const after = store.payloadQueueBudget(agent.session.id)
      if (after.carrierPendingBytes >= carrierPendingBytes && Number(agent.session.seq) === beforeSeq) return
    } else if (state.reservedBytes > 0) {
      await new Promise<void>(resolve => { state.waiters.push(resolve) })
    } else {
      return
    }
  }
}

export class ProjectExecutionPipeline extends ToolExecutionPipeline {
  override async prepare(input: ToolExecutionInput): Promise<ScheduledToolPreparation> {
    const prepared = await super.prepare(input)
    // A cancelled/invalid call may bypass pre-execute; it still has a real
    // just-appended root/start fact and receives an authoritative final record.
    bindProjectToolToken(prepared.exec)
    return prepared
  }
}

/** The registry decorates executable definitions and routes Projects streaming batches. */
export class ProjectToolRuntime extends ToolsService {
  private readonly bodyCancellations = new WeakMap<object, string>()
  private readonly scheduledFlushes = new WeakSet<ProjectDriverPersistence>()
  private readonly decoratedDefinitions = new WeakMap<ToolDefinition, ToolDefinition>()
  private readonly decoratedSet = new WeakSet<ToolDefinition>()
  private readonly decoratedExecutes = new WeakSet<ToolDefinition['execute']>()
  private readonly projectRoots = new WeakMap<object, { registry: ToolRegistry | undefined }>()
  private readonly projectUnscoped = {}
  private readonly projectHosts = new WeakMap<object, ToolRegistry>()
  private readonly wrappedRoots = new WeakMap<ToolRegistry, ToolRegistry>()
  private registrationsSource: Pick<ToolRegistry, 'get' | 'getAll'> | undefined
  constructor(ctx: Context) {
    super(ctx)
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'tool/ptc-dispatch-start') return
      const parent = activeBody.getStore()
      if (!parent || parent.agent.session !== session) return
      const key = String(event.data.subCallId)
      const queue = parent.nestedStarts.get(key) ?? []
      queue.push(event)
      parent.nestedStarts.set(key, queue)
    })
    ctx.on('tools/pre-execute', (exec, next) => {
      // Binding runs synchronously before native policy's first await.
      bindProjectToolToken(exec)
      return next()
    })
    ctx.on('tools/execute', async (exec, next) => {
      // The transport definition is shared across Agents. Output rendering
      // belongs to this actual dispatch, never to a mutable definition closure.
      const invocation = requireInvocation(exec)
      let result: Awaited<ReturnType<typeof next>>
      try {
        result = await activeOutput.run({ exec, invocation }, next)
      } finally {
        releaseInvocationReservations(invocation, 'render')
      }
      const projectedCanonical = invocation.lastPayloadBytes * 2
      while (this.needsPayloadHeadroom(projectedCanonical)) {
        if (!await this.ensurePayloadHeadroom(invocation.agent.session, invocation.persistence, projectedCanonical)) break
      }
      return result
    })
    ctx.on('tools/post-execute', async (exec, _result, next) => {
      const decision = await next()
      const invocation = invocations.get(exec.token)
      if (invocation !== undefined) {
        const projectedFinal = Math.ceil(invocation.lastPayloadBytes * 1.5)
        const ownReserved = invocationReservedBytes(invocation)
        while (this.needsPayloadHeadroom(projectedFinal, false, ownReserved)) {
          if (!await this.ensurePayloadHeadroom(invocation.agent.session, invocation.persistence, projectedFinal, false, ownReserved)) break
        }
      }
      return decision
    })
    this.guard(exec => {
      if (!exec.agent) return undefined
      const invocation = requireInvocation(exec)
      invocation.persistence.assertHealthy()
      return undefined
    })
    ctx.on('tools/result', (exec, result) => {
      // Native contains observer errors. Explicitly poison only this carrier;
      // the finite scheduler and parent body's durability barrier rethrow it.
      let invocation: Invocation | undefined
      try {
        invocation = requireInvocation(exec)
        appendProjectRecording(invocation.agent.session, invocation.persistence, 'projects/tool-execution-final', {
          ...identity(exec, invocation), result: result as unknown as JsonValue,
        })
        const flushPersistence = invocation.persistence
        if (!this.scheduledFlushes.has(flushPersistence)) {
          this.scheduledFlushes.add(flushPersistence)
          queueMicrotask(() => queueMicrotask(() => {
            this.scheduledFlushes.delete(flushPersistence)
            void flushProjectRecording(flushPersistence).catch(() => {})
          }))
        }
        if (hasProjectObservabilitySink(this.ctx)) {
          const endedAtMs = Date.now()
          const errorCode = result.isError ? result.error.info?.code : undefined
          emitProjectObservability(this.ctx, {
            kind: 'tool.invocation',
            timestampMs: endedAtMs,
            ...(invocation.projectId === undefined ? {} : { projectId: invocation.projectId }),
            ...(invocation.logicalSessionId === undefined ? {} : { logicalSessionId: invocation.logicalSessionId }),
            carrierId: invocation.agent.session.id,
            ...(invocation.role === undefined ? {} : { role: invocation.role }),
            ...(invocation.turn === undefined ? {} : { turn: invocation.turn }),
            ...(invocation.step === undefined ? {} : { step: invocation.step }),
            ...(invocation.requestId === undefined ? {} : { requestId: invocation.requestId }),
            invocationId: invocation.invocationId,
            ...(invocation.parentInvocationId === undefined ? {} : { parentInvocationId: invocation.parentInvocationId }),
            callId: String(exec.callId),
            rootCallId: String(exec.rootCallId),
            toolName: exec.name,
            startedAtMs: invocation.startedAtMs,
            durationMs: Math.max(0, endedAtMs - invocation.startedAtMs),
            isError: result.isError,
            ...(errorCode === undefined ? {} : { errorCode }),
            concludesTurn: result.concludesTurn === true,
          })
        }
      } catch (error) {
        invocation ??= invocations.get(exec.token)
        invocation?.persistence.fail(error)
      } finally { releaseProjectToolToken(exec.token) }
    })
  }
  override register(tool: ToolDefinition): () => void {
    return super.register(this.decorate(tool))
  }
  override include(registry: Pick<ToolRegistry, 'get' | 'getAll'>): () => void {
    return super.include({
      get: (name, scope) => {
        const definition = registry.get(name, scope)
        return definition === undefined ? undefined : this.decorate(definition)
      },
      getAll: scope => registry.getAll(scope).map(definition => this.decorate(definition)),
    })
  }
  override setRoot(registry: ToolRegistry): () => void {
    const wrapped = this.wrapRootRegistry(registry)
    const scope = scopeOf(this.ctx)
    const key = scope ?? this.projectUnscoped
    const previous = this.projectRoots.get(key)
    const record: { registry: ToolRegistry | undefined } = { registry: wrapped }
    const installRoot = () => super.setRoot(wrapped)
    return this.ctx.effect(function* (this: ProjectToolRuntime) {
      this.projectRoots.set(key, record)
      let committed = false
      try {
        yield installRoot()
        committed = true
      } catch (error) {
        if (previous === undefined) this.projectRoots.delete(key)
        else this.projectRoots.set(key, previous)
        throw error
      }
      yield () => {
        if (committed) record.registry = undefined
        else if (previous === undefined) this.projectRoots.delete(key)
        else this.projectRoots.set(key, previous)
      }
    }.bind(this), 'projects.tools.setRoot()')
  }
  override setHosts(registry: ToolRegistry): () => void {
    const scope = scopeOf(this.ctx)
    const key = scope ?? this.projectUnscoped
    const installHosts = () => super.setHosts(registry)
    return this.ctx.effect(function* (this: ProjectToolRuntime) {
      yield installHosts()
      this.projectHosts.set(key, registry)
      yield () => {
        if (this.projectHosts.get(key) === registry) this.projectHosts.delete(key)
      }
    }.bind(this), 'projects.tools.setHosts()')
  }
  override execute(input: ProjectStreamingToolBatchInput): Promise<ProjectStreamingToolBatchResult>
  override execute(input: ToolBatchInput): Promise<ToolBatchResult>
  override async execute(input: ToolBatchInput): Promise<ToolBatchResult | ProjectStreamingToolBatchResult> {
    const root = this.selectExecutionRoot(input.agent)
    const pipeline = new ProjectExecutionPipeline(this.ctx, {
      get: (name, scope, toolStep) => {
        const entry = root.get(name, scope)
        return entry !== undefined && (toolStep?.declares(entry) ?? true) ? entry : undefined
      },
      reject: (exec) => {
        if (root.get(exec.name, exec.agent) !== undefined) return undefined
        if (this.registrationsSource?.get(exec.name, exec.agent) === undefined) return undefined
        const callable = exec.toolStep === undefined
          ? root.getAll(exec.agent)
          : exec.toolStep.declarations.filter(entry => root.get(entry.name, exec.agent) === entry)
        return new ToolNotFoundError(exec.name, [...new Set(callable.map(entry => entry.name))])
      },
    })
    if (isProjectStreamingToolBatch(input)) {
      const { persistence, acceptContext } = input[PROJECT_STREAM_TOOL_BATCH]
      const result = await executeProjectToolBatch(
        input,
        pipeline,
        persistence,
        acceptContext,
        () => DEFAULT_MAX_PARALLEL_TOOL_CALLS,
      )
      return { kind: 'projects-streamed', ...result }
    }
    return executeToolBatch(input, pipeline)
  }
  private selectExecutionRoot(scope?: ScopeKey): Pick<ToolRegistry, 'get' | 'getAll'> {
    const record = [...scopeChainOf(scope), this.projectUnscoped]
      .map(key => this.projectRoots.get(key))
      .find(found => found !== undefined)
    if (record?.registry === undefined) throw new ToolRegistryUnavailableError()
    return [...scopeChainOf(scope), this.projectUnscoped]
      .map(key => this.projectHosts.get(key))
      .find(found => found !== undefined) ?? record.registry
  }
  private wrapRootRegistry(registry: ToolRegistry): ToolRegistry {
    const existing = this.wrappedRoots.get(registry)
    if (existing !== undefined) return existing
    const wrapped: ToolRegistry = {
      register: tool => registry.register(this.decorate(tool)),
      include: source => {
        this.registrationsSource ??= source
        return registry.include(source)
      },
      get: (name, scope) => {
        const definition = registry.get(name, scope)
        return definition === undefined ? undefined : this.decorate(definition)
      },
      getAll: scope => registry.getAll(scope).map(definition => this.decorate(definition)),
    }
    this.wrappedRoots.set(registry, wrapped)
    return wrapped
  }
  private isAlreadyDecorated(definition: ToolDefinition): boolean {
    if (this.decoratedSet.has(definition)) return true
    if (this.decoratedExecutes.has(definition.execute)) return true
    for (let current = definition.origin; current !== undefined; current = current.origin) {
      if (this.decoratedSet.has(current) || this.decoratedExecutes.has(current.execute)) return true
    }
    return false
  }
  /** Also decorates root-owned transport definitions outside registrations, preserving getters and identity. */
  decorate(definition: ToolDefinition): ToolDefinition {
    if (this.isAlreadyDecorated(definition)) {
      this.decoratedSet.add(definition)
      return definition
    }
    const cached = this.decoratedDefinitions.get(definition)
    if (cached !== undefined) return cached
    const decorated = Object.defineProperties(
      Object.create(Object.getPrototypeOf(definition)) as ToolDefinition,
      Object.getOwnPropertyDescriptors(definition),
    )
    Object.defineProperties(decorated, {
      origin: { value: definition, enumerable: true, configurable: true },
      output: {
        enumerable: true,
        configurable: true,
        value: {
          ...definition.output,
          render: (args: unknown, value: JsonValue) => {
            const content = definition.output.render(args, value)
            const body = activeOutput.getStore()
            if (body) {
              const event = appendProjectRecording(body.invocation.agent.session, body.invocation.persistence, 'projects/tool-execution-return', {
                ...identity(body.exec, body.invocation), phase: 'rendered', origin: 'body', value, content,
              })
              body.invocation.lastPayloadBytes = Math.max(body.invocation.lastPayloadBytes, recordedPayloadBytes(event))
            }
            return content
          },
          ...definition.output.presentationMeta ? { presentationMeta: (args: unknown, value: JsonValue) => {
            const meta = definition.output.presentationMeta!(args, value)
            const body = activeOutput.getStore()
            if (body) {
              const event = appendProjectRecording(body.invocation.agent.session, body.invocation.persistence, 'projects/tool-execution-return', {
                ...identity(body.exec, body.invocation), phase: 'presentation-meta', origin: 'body', meta,
              })
              body.invocation.lastPayloadBytes = Math.max(body.invocation.lastPayloadBytes, recordedPayloadBytes(event))
            }
            return meta
          } } : {},
        },
      },
      projectContent: {
        enumerable: true,
        configurable: true,
        value: (exec: Readonly<ToolExecution>, result: Parameters<NonNullable<ToolDefinition['projectContent']>>[1]) => {
          const invocation = requireInvocation(exec)
          try {
            const event = appendProjectRecording(invocation.agent.session, invocation.persistence, 'projects/tool-execution-return', {
              ...identity(exec, invocation), phase: 'canonical', origin: 'pipeline', result: result as unknown as JsonValue, content: result.content,
            })
            invocation.lastPayloadBytes = Math.max(invocation.lastPayloadBytes, recordedPayloadBytes(event))
          } catch (error) { invocation.persistence.fail(error); throw error }
          return definition.projectContent?.(exec, result)
        },
      },
      finalizeContent: {
        enumerable: true,
        configurable: true,
        value: (exec: Readonly<ToolExecution>, result: Parameters<NonNullable<ToolDefinition['finalizeContent']>>[1]) => {
          const content = definition.finalizeContent?.(exec, result)
          const cancellation = this.bodyCancellations.get(exec)
          this.bodyCancellations.delete(exec)
          if (!result.isError || cancellation === undefined) return content
          // Keep native status/code and the raw throw/canonical evidence. Only
          // the known object-cause placeholder needs a readable presentation.
          return (content ?? result.content).map(block => block.type === 'text' && block.text === 'Error: [object Object]'
            ? { ...block, text: `Error: tool call aborted (${cancellation})` } : block)
        },
      },
      execute: {
        enumerable: true,
        configurable: true,
        value: async (args: unknown, exec: ToolRunContext) => {
          const invocation = requireInvocation(exec)
          // defineTool validates inside execute; validate first so a rejected
          // argument is never recorded as actual user body entry.
          const violations = validateJsonSchemaValue(definition.parameters as JsonSchemaNode, args, '')
          if (violations.length > 0) throw new ToolArgsError(violations)
          const { agent, persistence } = invocation
          const fact = identity(exec, invocation)
          appendProjectRecording(agent.session, persistence, 'projects/tool-execution-start', { ...fact, arguments: snapshot(args) })
          await flushProjectRecording(persistence)
          let value: unknown
          try {
            value = await activeBody.run(invocation, () => definition.execute(args, exec))
          } catch (error: unknown) {
            persistence.assertHealthy()
            while (this.needsPayloadHeadroom(0, true)) {
              if (!await this.ensurePayloadHeadroom(agent.session, persistence, 0, true)) break
            }
            const throwEvent = appendProjectRecording(agent.session, persistence, 'projects/tool-execution-return', {
              ...fact, phase: 'throw', origin: 'body', error: { message: error instanceof Error ? error.message : String(error), ...error instanceof Error ? { name: error.name } : {} },
            })
            invocation.lastPayloadBytes = Math.max(invocation.lastPayloadBytes, recordedPayloadBytes(throwEvent))
            if (exec.signal.aborted && error === exec.signal.reason && error !== null && typeof error === 'object' && 'kind' in error) {
              const cause = error as { kind: unknown; reason?: unknown }
              if (['user', 'parent', 'disposed'].includes(String(cause.kind))) this.bodyCancellations.set(exec, String(cause.kind))
              else if (cause.kind === 'hook' && typeof cause.reason === 'string') this.bodyCancellations.set(exec, `hook: ${cause.reason}`)
            }
            throw error
          }
          // Recording failure never becomes an ordinary recoverable body throw.
          persistence.assertHealthy()
          while (this.needsPayloadHeadroom(0, true)) {
            if (!await this.ensurePayloadHeadroom(agent.session, persistence, 0, true)) break
          }
          // 原始记录由 payload owner 同步校验并捕获，此处不重复复制。
          const returnedEvent = appendProjectRecording(agent.session, persistence, 'projects/tool-execution-return', { ...fact, phase: 'value', origin: 'body', value: value as JsonValue })
          const payloadBytes = recordedPayloadBytes(returnedEvent)
          invocation.lastPayloadBytes = Math.max(invocation.lastPayloadBytes, payloadBytes)
          const projectedRender = payloadBytes * 3
          const reserve = this.acquireRenderReservation(agent.session, persistence, invocation, projectedRender)
          if (reserve !== undefined) await reserve
          return value
        },
      },
    })
    this.decoratedDefinitions.set(definition, decorated)
    this.decoratedSet.add(decorated)
    this.decoratedExecutes.add(decorated.execute)
    return decorated
  }
  private payloadStore(): ProjectSessionPersistence | undefined {
    const persistence = this.ctx.get('sessionPersistence')
    return persistence instanceof ProjectSessionPersistence ? persistence : undefined
  }
  /** Atomically wait for headroom and reserve render bytes with zero await between check and increment. */
  private acquireRenderReservation(
    session: Session,
    persistence: ProjectDriverPersistence,
    invocation: Invocation,
    projectedBytes: number,
  ): Promise<void> | void {
    if (projectedBytes <= 0) return
    const store = this.payloadStore()
    if (store === undefined) return
    const state = backpressureStateFor(store)
    const tryReserve = (): boolean => {
      const { pendingBytes, maxPendingBytes } = store.payloadQueueBudget()
      const threshold = Math.floor(maxPendingBytes / 2)
      if ((pendingBytes === 0 && state.reservedBytes === 0)
        || pendingBytes + state.reservedBytes + projectedBytes <= threshold) {
        createReservationHold(state, 'render', projectedBytes, invocation)
        return true
      }
      return false
    }
    if (tryReserve()) return
    return (async () => {
      while (true) {
        if (tryReserve()) return
        const { carrierPendingBytes } = store.payloadQueueBudget(session.id)
        if (carrierPendingBytes > 0) {
          const beforeSeq = Number(session.seq)
          await flushProjectRecording(persistence)
          const after = store.payloadQueueBudget(session.id)
          if (after.carrierPendingBytes >= carrierPendingBytes && Number(session.seq) === beforeSeq) {
            if (tryReserve()) return
            createReservationHold(state, 'render', projectedBytes, invocation)
            return
          }
        } else if (state.reservedBytes > 0) {
          await new Promise<void>(resolve => { state.waiters.push(resolve) })
        } else {
          // Pending backlog belongs exclusively to another carrier; reserve and proceed.
          createReservationHold(state, 'render', projectedBytes, invocation)
          return
        }
      }
    })()
  }
  private needsPayloadHeadroom(projectedBytes: number, preStage = false, ownReserved = 0): boolean {
    const store = this.payloadStore()
    if (store === undefined) return false
    const { pendingBytes, maxPendingBytes } = store.payloadQueueBudget()
    const otherReserved = Math.max(0, (payloadBackpressure.get(store.backpressureOwner)?.reservedBytes ?? 0) - ownReserved)
    if (pendingBytes === 0 && otherReserved === 0) return false
    const threshold = Math.floor(maxPendingBytes / (preStage ? 4 : 2))
    return pendingBytes + otherReserved + projectedBytes > threshold
  }
  private async ensurePayloadHeadroom(session: Session, persistence: ProjectDriverPersistence, projectedBytes: number, preStage = false, ownReserved = 0): Promise<boolean> {
    const store = this.payloadStore()
    if (store === undefined) return false
    const state = backpressureStateFor(store)
    while (true) {
      const { pendingBytes, carrierPendingBytes, maxPendingBytes } = store.payloadQueueBudget(session.id)
      const otherReserved = Math.max(0, state.reservedBytes - ownReserved)
      if (pendingBytes === 0 && otherReserved === 0) return true
      const threshold = Math.floor(maxPendingBytes / (preStage ? 4 : 2))
      if (pendingBytes + otherReserved + projectedBytes <= threshold) return true
      if (carrierPendingBytes > 0) {
        const beforeSeq = Number(session.seq)
        await flushProjectRecording(persistence)
        const after = store.payloadQueueBudget(session.id)
        if (after.carrierPendingBytes >= carrierPendingBytes && Number(session.seq) === beforeSeq) return false
      } else if (otherReserved > 0) {
        await new Promise<void>(resolve => { state.waiters.push(resolve) })
      } else {
        // Pending backlog belongs exclusively to another carrier; flushing this one cannot free it.
        return false
      }
    }
  }
}
export default ProjectToolRuntime
