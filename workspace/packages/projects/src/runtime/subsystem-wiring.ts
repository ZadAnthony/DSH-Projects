import { createHash } from 'node:crypto'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionLogOffset, type Session, type SessionHeader } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-questions'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

import { communicationError } from '../communication/contract.ts'
import { NativeInputPort } from '../communication/native-input.ts'
import { CommunicationQuery } from '../communication/query.ts'
import { CommunicationOperationRepository } from '../communication/records.ts'
import { CommunicationSavedRead } from '../communication/saved-read.ts'
import { CommunicationService, type CommunicationAccess } from '../communication/service.ts'
import { CommunicationTranscript } from '../communication/transcript.ts'
import type { CommunicationEndpoint, CommunicationSessionIdentity } from '../communication/types.ts'
import { CommunicationVisibleReader, communicationAttachmentVerifier } from '../communication/visible-reader.ts'
import { MainContinuityHistory } from '../continuity/history.ts'
import { MainSessionManager } from '../continuity/manager.ts'
import { MainContinuityNative, readMainNativePolicy } from '../continuity/native.ts'
import { MainContinuityRuntime } from '../continuity/runtime.ts'
import { ProjectsCoreAccess } from '../core/core-access.ts'
import { libraryCorePort, memoryCorePort } from '../core/core-modules.ts'
import { ProjectExecutionLifecycle } from '../core/lifecycle-runtime.ts'
import type { SchedulePendingConsumer } from '../features/schedule/contract.ts'
import {
  createScheduleNativeFolder,
  foldScheduleNativeEvents,
  type ScheduleNativeFolder,
  type ScheduleNativeObservation,
} from '../features/schedule/native.ts'
import { coordinateSchedulePending } from '../features/schedule/pending.ts'
import type { ScheduleClockBoundary } from '../features/schedule/power-facts.ts'
import { ProjectScheduleRuntime, type ScheduleRuntimeTarget } from '../features/schedule/runtime.ts'
import {
  installProjectHistoryTools,
  type HistoryArgs,
  type PreparedProjectHistoryContent,
  type ProjectToolRuntime,
} from '../harness/project-tools.ts'
import type { ProjectControlToolRuntime } from '../harness/project-control-tools.ts'
import { LibraryService } from '../library/library-service.ts'
import { LibraryStore } from '../library/library-store.ts'
import { ProjectMemoryRuntime } from '../memory/memory-bot-runtime.ts'
import { ProjectMemoryService } from '../memory/memory-service.ts'
import type { ProjectMemoryNotice } from '../memory/memory-types.ts'
import type { ProjectDetail, ProjectInvocationInput } from '../public-types.ts'
import { ProjectSourceDeletion, type ProjectTargetDeletionCut } from '../records/deletion-all.ts'
import type { ProjectStore } from '../records/records.ts'
import type {
  MainCarrierPreparation,
  Project,
  ProjectHostOwnership,
  ProjectMembership,
  ProjectSession,
  ProjectSnapshot,
} from '../records/records-types.ts'
import { ProjectHistoryReader, type ProjectHistoryContentRequest } from '../sources/project-history.ts'
import type { PreparedToolRead } from '../sources/tool-read-pages.ts'
import type { ProjectsRuntimeComposition } from '../stock/project-ports.ts'
import { onProjectCancelRequested, onProjectTurnSettled } from '../stock/request/harness.ts'
import { AgentScopeInstaller } from './agent-scope-installer.ts'
import { BackgroundBotManager } from './background-bots.ts'
import { MembershipIndex } from './membership-index.ts'
import { OperationAdmission } from './operation-admission.ts'
import { ProjectFeatureModules } from './project-features.ts'

interface ScheduleSessionFoldCache {
  readonly hostSessionId: string
  nextSeq: number
  readonly folder: ScheduleNativeFolder
}

const scheduleSessionFoldCache = new WeakMap<Session, ScheduleSessionFoldCache>()

function foldLiveScheduleEventsIncremental(session: Session, hostSessionId: string): readonly ScheduleNativeObservation[] {
  const sessionSeq = typeof session.seq === 'number' ? session.seq : undefined
  let cached = scheduleSessionFoldCache.get(session)
  if (
    cached === undefined
    || cached.hostSessionId !== hostSessionId
    || (sessionSeq !== undefined && sessionSeq < cached.nextSeq)
  ) {
    cached = { hostSessionId, nextSeq: 0, folder: createScheduleNativeFolder(hostSessionId) }
    scheduleSessionFoldCache.set(session, cached)
  }
  if (sessionSeq !== undefined && sessionSeq === cached.nextSeq) return cached.folder.observations
  const tail = session.snapshotEvents(SessionLogOffset(cached.nextSeq))
  let delta = tail
  if (tail.length === 0) {
    if (sessionSeq === undefined && cached.nextSeq > 0) {
      const full = session.snapshotEvents()
      if (full.length === 0 || Number(full[full.length - 1]!.seq) + 1 < cached.nextSeq) {
        cached = { hostSessionId, nextSeq: 0, folder: createScheduleNativeFolder(hostSessionId) }
        scheduleSessionFoldCache.set(session, cached)
        delta = full
      }
    }
  } else if (Number(tail[0]!.seq) < cached.nextSeq) {
    if (Number(tail[tail.length - 1]!.seq) + 1 < cached.nextSeq) {
      cached = { hostSessionId, nextSeq: 0, folder: createScheduleNativeFolder(hostSessionId) }
      scheduleSessionFoldCache.set(session, cached)
      delta = tail
    } else {
      delta = tail.filter(event => Number(event.seq) >= cached!.nextSeq)
    }
  }
  if (delta.length > 0) {
    try {
      cached.folder.apply(delta)
    } catch (error) {
      scheduleSessionFoldCache.delete(session)
      throw error
    }
    cached.nextSeq = Number(delta[delta.length - 1]!.seq) + 1
  }
  return cached.folder.observations
}

export interface ScheduleTargetStatus {
  projectArchived: boolean
  sessionArchived: boolean
  projectRestoredAt?: string
  sessionRestoredAt?: string
}

export function createLifecycleRuntime(deps: {
  readonly ctx: Context
  readonly store: ProjectStore
  readonly composition: ProjectsRuntimeComposition
  readonly membership: MembershipIndex
  readonly admission: OperationAdmission
  readonly lifecycleDetailListeners: ReadonlySet<(snapshot: ProjectSnapshot) => void>
  readonly hasCatalogSubscription: () => boolean
  readonly suspendBackground: (projectId: string) => Promise<unknown>
  readonly resumeBackground: (projectId: string) => void
  readonly scheduleNow: () => string
  readonly scheduleCaptureBoundary: () => ScheduleClockBoundary
  readonly scheduleHint: () => Promise<void>
}): ProjectExecutionLifecycle {
  return new ProjectExecutionLifecycle(
    deps.ctx,
    deps.store,
    id => deps.membership.membershipsByHostSessionId.get(id),
    snapshot => {
      deps.membership.replaceProjectMembership(snapshot)
      for (const listener of deps.lifecycleDetailListeners) listener(snapshot)
    },
    {
      suspend: projectId => deps.suspendBackground(projectId),
      resume: projectId => { deps.resumeBackground(projectId) },
    },
    {
      nativeStorageDataRoot: deps.composition.paths.dataRoot,
      canDrive: id => !deps.membership.withheldMainHosts.has(id),
      changed: () => {
        if (deps.membership.snapshotsByProjectId.size > 0 || deps.hasCatalogSubscription()) {
          deps.membership.publishCatalogSnapshot()
        }
      },
      rootFor: id => deps.membership.carrierRoot(id),
      modelInitializationFailed: id => deps.membership.modelInitializationErrors.has(SessionId(id)),
      drain: ids => deps.admission.drainTargetOperations(ids),
      now: () => deps.scheduleNow(),
      captureBoundary: () => deps.scheduleCaptureBoundary(),
      hint: () => deps.scheduleHint(),
    },
    deps.composition.ports.control,
  )
}

export function createMemoryRuntime(deps: {
  readonly ctx: Context
  readonly store: ProjectStore
  readonly core: ProjectsCoreAccess
  readonly memory: ProjectMemoryService
  readonly composition: ProjectsRuntimeComposition
  readonly ensureMemoryBot: (projectId: string) => Promise<Agent>
  readonly historyForProject: (projectId: string, args: HistoryArgs, signal: AbortSignal) => Promise<JsonValue>
  readonly prepareHistoryReadFor: (
    exec: ToolRunContext,
    args: HistoryArgs,
    authorize: (next: ToolRunContext) => Promise<{ projectId: string }>,
  ) => Promise<PreparedToolRead>
  readonly prepareHistoryContent: (
    projectId: string,
    exec: ToolRunContext,
    args: ProjectHistoryContentRequest,
  ) => Promise<PreparedProjectHistoryContent>
  readonly publishMemoryNotice: (notice: ProjectMemoryNotice) => void
}): ProjectMemoryRuntime {
  return new ProjectMemoryRuntime(deps.ctx, deps.store, deps.core, deps.memory, {
    ensureBot: projectId => deps.ensureMemoryBot(projectId),
    invocations: deps.composition.ports.invocations,
    sourceTools: {
      names: ['project_history'],
      install: (agent, resolveRequest) => installProjectHistoryTools(agent, {
        history: async (exec, args) => {
          const request = await resolveRequest(exec)
          return deps.historyForProject(request.projectId, args, exec.signal)
        },
        prepareHistoryRead: (exec, args) => deps.prepareHistoryReadFor(exec, args, async next => {
          const request = await resolveRequest(next)
          return { projectId: request.projectId }
        }),
        readHistoryContent: async (exec, args) => {
          const request = await resolveRequest(exec)
          return deps.prepareHistoryContent(request.projectId, exec, args)
        },
      }),
    },
    notify: (projectId, changes) => {
      if (changes.length === 0) return
      deps.publishMemoryNotice({
        projectId,
        kind: changes.some(change => change.kind === 'updated') ? 'updated' : 'added',
        memoryIds: [...new Set(changes.map(change => change.memoryId))],
      })
    },
  })
}

export function currentScheduleTargetStatus(
  target: ScheduleRuntimeTarget,
  membership: MembershipIndex,
  admission: OperationAdmission,
  lifecycle: ProjectExecutionLifecycle,
): ScheduleTargetStatus {
  admission.assertTargetAdmitting(target.hostSessionId)
  const current = membership.membershipsByHostSessionId.get(target.hostSessionId)
  if (
    current?.project.id !== target.projectId
    || current.session.id !== target.id
    || (current.session.role !== 'main' && current.session.role !== 'execution')
    || current.session.sourceLifecycle.kind !== 'available'
  ) {
    throw new Error('当前定时目标不是可用的原工作会话。')
  }
  return {
    projectArchived: current.project.archived,
    sessionArchived: current.session.archived || !lifecycle.canDrive(target.hostSessionId),
    ...lifecycle.restoredAt(target.projectId, target.hostSessionId),
  }
}

export function createScheduleRuntime(deps: {
  readonly ctx: Context
  readonly dataRoot: string
  readonly store: ProjectStore
  readonly core: ProjectsCoreAccess
  readonly lifecycle: ProjectExecutionLifecycle
  readonly composition: ProjectsRuntimeComposition
  readonly membership: MembershipIndex
  readonly admission: OperationAdmission
  readonly isDisposed: () => boolean
  readonly installProjectAgentScope: (agent: Agent, membership: ProjectMembership) => Promise<void>
  readonly resolveScheduleAccess: ProjectFeatureModules['resolveScheduleAccess']
}): ProjectScheduleRuntime {
  const currentTarget = (target: ScheduleRuntimeTarget): ScheduleTargetStatus =>
    currentScheduleTargetStatus(target, deps.membership, deps.admission, deps.lifecycle)

  const prepareConfigurationTarget = async (target: ScheduleRuntimeTarget): Promise<SchedulePendingConsumer> => {
    const assertCurrent = () => {
      deps.admission.assertTargetAdmitting(target.hostSessionId)
      const current = deps.membership.membershipsByHostSessionId.get(target.hostSessionId)
      if (
        deps.isDisposed()
        || current?.project.id !== target.projectId
        || current.session.id !== target.id
        || (current.session.role !== 'main' && current.session.role !== 'execution')
      ) {
        throw new Error('设置目标归属已变化或已不可用。')
      }
    }
    assertCurrent()
    let agent = deps.ctx.agents.get(SessionId(target.hostSessionId))
    let hold: { assertCurrent(header: SessionHeader): void; release(): void } | undefined
    if (agent === undefined) {
      const current = currentTarget(target)
      const read = await deps.core.readNativePrefix(target.projectId, target.hostSessionId)
      if (!read.readable) throw new Error(read.reason)
      const pending = foldScheduleNativeEvents(read.events, target.hostSessionId).some(row => row.current && row.pending !== undefined)
      assertCurrent()
      agent = deps.ctx.agents.get(SessionId(target.hostSessionId))
      if (agent === undefined && pending && !current.projectArchived && !current.sessionArchived) {
        const inspected = await deps.composition.ports.control.inspect(SessionId(target.hostSessionId))
        assertCurrent()
        // Existing factory initialization observes the cut before its first possible Inbox claim.
        hold = deps.lifecycle.prepareScheduleConfiguration(inspected.meta)
        try {
          const resolved = await deps.composition.ports.control.resolveScheduleConfiguration(inspected.meta, hold)
          if ('error' in resolved) throw new Error(resolved.error.message)
          agent = resolved.agent
          const membership = deps.membership.membershipsByHostSessionId.get(target.hostSessionId)
          if (membership === undefined || membership.project.id !== target.projectId || membership.session.id !== target.id) {
            throw new Error('设置准备目标归属已变化。')
          }
          await deps.installProjectAgentScope(agent, membership)
        } catch (error) {
          hold.release()
          throw error
        }
      }
      if (agent === undefined) {
        let connected: Agent | undefined
        return {
          assertCurrent,
          apply: state => {
            assertCurrent()
            connected = deps.ctx.agents.get(SessionId(target.hostSessionId))
            return connected === undefined
              ? { kind: pending ? 'not-connected' as const : 'unchanged' as const, updatedMessageIds: [], removedMessageIds: [] }
              : coordinateSchedulePending(connected, { projectId: target.projectId, sessionId: target.id, hostSessionId: target.hostSessionId }, state)
          },
          flush: () => connected === undefined ? Promise.resolve(false) : deps.ctx.sessions.flush(connected.session),
        }
      }
    }
    const exact = agent
    return {
      assertCurrent,
      apply: state => {
        assertCurrent()
        if (deps.ctx.agents.get(SessionId(target.hostSessionId)) !== exact) throw new Error('原会话待执行owner已变化。')
        return coordinateSchedulePending(exact, { projectId: target.projectId, sessionId: target.id, hostSessionId: target.hostSessionId }, state)
      },
      flush: () => deps.ctx.sessions.flush(exact.session),
      ...(hold === undefined ? {} : { release: () => hold.release() }),
    }
  }

  /** Prepare the original pending Inbox owner in every real carrier, preserving each accepted identity. */
  const prepareConfigurations = async (target: ScheduleRuntimeTarget): Promise<SchedulePendingConsumer> => {
    const carriers = await deps.store.listSessionCarriers(target.projectId, target.id)
    const consumers: SchedulePendingConsumer[] = []
    const needsFlush = new Set<SchedulePendingConsumer>()
    try {
      for (const carrier of carriers) {
        if (carrier.sourceLifecycle.kind !== 'available') continue
        consumers.push(await prepareConfigurationTarget({ ...target, hostSessionId: carrier.hostSessionId }))
      }
      if (consumers.length === 0) throw new Error('定时目标没有可读取的原承载。')
      return {
        assertCurrent: () => { for (const consumer of consumers) consumer.assertCurrent() },
        apply: state => {
          const effects = consumers.map(consumer => {
            const effect = consumer.apply(state)
            if (effect.kind !== 'unchanged') needsFlush.add(consumer)
            return effect
          })
          const kind = effects.some(effect => effect.kind === 'unconfirmed') ? 'unconfirmed' as const
            : effects.some(effect => effect.kind === 'not-connected') ? 'not-connected' as const
              : effects.some(effect => effect.kind === 'applied') ? 'applied' as const : 'unchanged' as const
          return {
            kind,
            updatedMessageIds: effects.flatMap(effect => effect.updatedMessageIds),
            removedMessageIds: effects.flatMap(effect => effect.removedMessageIds),
            ...(effects.some(effect => effect.error !== undefined)
              ? { error: effects.flatMap(effect => effect.error === undefined ? [] : [effect.error]).join('；') }
              : {}),
          }
        },
        flush: async () => {
          const results = await Promise.all([...needsFlush].map(consumer => consumer.flush()))
          return results.every(Boolean)
        },
        release: () => { for (const consumer of consumers.toReversed()) consumer.release?.() },
      }
    } catch (error) {
      for (const consumer of consumers.toReversed()) consumer.release?.()
      throw error
    }
  }

  let lastCorruptSignature = ''
  return new ProjectScheduleRuntime({
    withMetadataWrite: (target, activity, action, signal, authorization) => deps.core.withMetadataWrite(target.projectId, fresh => {
      if (authorization !== undefined) {
        if (authorization.projectId !== target.projectId) throw new Error('定时实际调用者属于其它项目。')
        if (authorization.actor.kind === 'session') {
          if (authorization.actor.hostSessionId === undefined) throw new Error('定时实际调用者缺少承载。')
          const caller = deps.core.assertMetadataSession(fresh, {
            sessionId: authorization.actor.sessionId,
            hostSessionId: authorization.actor.hostSessionId,
            roles: ['main', 'execution'],
            activity: 'active',
          })
          if (caller.session.role !== 'main' && caller.session.id !== target.id) throw new Error('执行会话不能派发其它会话的定时。')
        }
      }
      deps.core.assertMetadataSession(fresh, {
        sessionId: target.id,
        hostSessionId: target.hostSessionId,
        roles: ['main', 'execution'],
        activity,
      })
    }, scope => action(scope), signal),
    projects: async () => {
      const { projects, corrupted } = await deps.store.listProjectsResilient()
      const signature = corrupted.map(item => `${item.projectId}:${item.error}`).join('|')
      if (signature !== lastCorruptSignature) {
        lastCorruptSignature = signature
        if (corrupted.length > 0) {
          deps.ctx.logger.warn(`projects: schedule tick skipped ${corrupted.length} corrupt project record(s): ${corrupted.map(item => item.projectId).join(', ')}`)
        }
      }
      return projects.map(project => ({ projectId: project.id, projectDirectory: join(deps.dataRoot, project.id) }))
    },
    targets: async projectId => (await deps.store.listDispatchTargets(projectId)).flatMap<ScheduleRuntimeTarget>(session =>
      session.role !== 'main' && session.role !== 'execution' ? [] : [{
        projectId,
        projectDirectory: join(deps.dataRoot, projectId),
        id: session.id,
        hostSessionId: session.hostSessionId,
        role: session.role,
        title: session.title,
        archived: session.archived,
      }],
    ),
    native: async target => {
      const rows = await deps.store.listSessionCarriers(target.projectId, target.id)
      const observations = await Promise.all(rows.map(async carrier => {
        if (carrier.sourceLifecycle.kind !== 'available') throw new Error('定时原承载来源已不可读；不能按空历史处理。')
        const read = await deps.core.readNativePrefix(target.projectId, carrier.hostSessionId)
        if (!read.readable) throw new Error(read.reason)
        return foldScheduleNativeEvents(read.events, carrier.hostSessionId)
      }))
      return observations.flat()
    },
    prepare: async (target, start) => {
      const resolve = () => deps.composition.ports.control.resolve(SessionId(target.hostSessionId))
      const resolved = await (start === undefined ? resolve() : start(resolve))
      if ('error' in resolved) throw new Error(resolved.error.message)
      const membership = deps.membership.membershipsByHostSessionId.get(target.hostSessionId)
      if (
        membership === undefined
        || membership.project.id !== target.projectId
        || membership.session.id !== target.id
        || (membership.session.role !== 'main' && membership.session.role !== 'execution')
      ) {
        throw new Error('定时工作目标归属已变化。')
      }
      await deps.installProjectAgentScope(resolved.agent, membership)
      const agent = resolved.agent
      const assertCurrent = () => {
        const current = currentTarget(target)
        if (deps.isDisposed() || current.projectArchived || current.sessionArchived) throw new Error('原会话已停止接纳设置和新工作。')
      }
      return {
        observations: () => foldLiveScheduleEventsIncremental(agent.session, target.hostSessionId),
        send: (source, prompt) => {
          const message = createUserMessage({ source, content: [{ type: 'text', text: prompt }] })
          assertCurrent()
          agent.send(message, 'next-turn', true)
          return String(message.id)
        },
        flush: () => deps.ctx.sessions.flush(agent.session),
        prepareInput: (source, prompt) => {
          const message = createUserMessage({ source, content: [{ type: 'text', text: prompt }] })
          return {
            messageId: String(message.id),
            send: () => {
              assertCurrent()
              agent.send(message, 'next-turn', true)
            },
          }
        },
        pending: {
          assertCurrent,
          apply: state => {
            assertCurrent()
            return coordinateSchedulePending(agent, { projectId: target.projectId, sessionId: target.id, hostSessionId: target.hostSessionId }, state)
          },
          flush: () => deps.ctx.sessions.flush(agent.session),
        },
      }
    },
    prepareConfiguration: target => prepareConfigurations(target),
    current: target => currentTarget(target),
    withTargetAdmission: (target, operation, run) => deps.admission.withCurrentMainAdmission(target.projectId, target.id, operation, async lease => {
      const current = await deps.store.findDispatchTarget(target.projectId, target.id)
      if (current === undefined || (current.role !== 'main' && current.role !== 'execution') || current.hostSessionId !== lease.hostSessionId) {
        throw new Error('定时工作目标归属已变化。')
      }
      const actual: ScheduleRuntimeTarget = {
        ...target,
        hostSessionId: lease.hostSessionId,
        role: current.role,
        title: current.title,
        archived: current.archived,
      }
      lease.assertCurrent()
      return deps.admission.withTargetOperation(lease.hostSessionId, () => run(actual, () => lease.assertCurrent()))
    }),
    access: request => deps.resolveScheduleAccess(request),
  })
}

export function createSessionManager(deps: {
  readonly ctx: Context
  readonly core: ProjectsCoreAccess
  readonly continuityHistory: MainContinuityHistory
  readonly features: ProjectFeatureModules
  readonly memory: ProjectMemoryService
  readonly composition: ProjectsRuntimeComposition
}): MainSessionManager {
  return new MainSessionManager(
    deps.ctx,
    deps.core,
    (projectId, mainId) => deps.continuityHistory.reader(projectId, mainId),
    {
      overview: (projectId, signal) => deps.features.overview().readContext({ projectId, ...(signal === undefined ? {} : { signal }) }),
      memoryList: request => deps.memory.list(request),
      memoryRead: (request, id) => deps.memory.read(request, id),
      observations: async (envelope, _signal) => {
        const main = deps.ctx.agents.get(SessionId(envelope.hostSessionId))
        const observedAt = new Date().toISOString()
        if (main === undefined) {
          return { observedAt, state: 'unknown' as const, contextUsage: null, limitations: ['当前承载没有活动Agent；用量观测未知。'], sources: [] }
        }
        const projection = deps.ctx.sessionProjections.snapshot(main.session, ['contextPressure'])
        return {
          observedAt,
          state: main.status,
          contextUsage: projection.values.contextPressure === undefined ? null : {
            ...projection.values.contextPressure,
            asOfSeq: projection.asOfSeq,
          } as unknown as JsonValue,
          limitations: [],
          sources: [],
        }
      },
    },
    (window, capacity, signal) => deps.continuityHistory.fit(window, capacity, signal),
    deps.composition.ports,
  )
}

export function createContinuityRuntime(deps: {
  readonly ctx: Context
  readonly store: ProjectStore
  readonly admission: OperationAdmission
  readonly membership: MembershipIndex
  readonly continuityHistory: MainContinuityHistory
  readonly sessionManager: MainSessionManager
  readonly features: ProjectFeatureModules
  readonly composition: ProjectsRuntimeComposition
  readonly handles: Map<string, AgentHandle>
  readonly timeoutMs: number
  readonly debounceMs?: number
  readonly skipFirstTurnWhenSingleCarrier?: boolean
  readonly ensureSessionManager: (projectId: string) => Promise<Agent>
  readonly installPreparedMainScope: (agent: Agent, ownership: Extract<ProjectHostOwnership, { kind: 'preparation' }>) => Promise<void>
  readonly activatePublishedMainScope: (agent: Agent) => Promise<void>
}): { readonly continuityNative: MainContinuityNative; readonly continuity: MainContinuityRuntime; readonly dispose: () => void } {
  const continuityNative = new MainContinuityNative(deps.ctx, deps.store, deps.composition.ports.control)
  const continuity = new MainContinuityRuntime(
    deps.ctx,
    deps.store,
    deps.admission.mainAdmission,
    deps.continuityHistory,
    deps.sessionManager,
    deps.timeoutMs,
    {
      current: host => {
        const owner = deps.membership.ownershipByHost.get(host)
        return owner?.kind === 'current' ? deps.membership.membershipsByHostSessionId.get(host) : undefined
      },
      configuration: async (agent, membership) => {
        const instructions = (await deps.features.settings.prepareSessionInstructions({
          projectId: membership.project.id,
          sessionId: membership.session.id,
        })).get()
        if (!instructions.available) throw new Error('Current main instructions are unavailable.')
        return createHash('sha256').update(JSON.stringify({
          selection: agent.model.current(),
          options: agent.options,
          cwd: agent.session.header.cwd,
          preset: agent.session.header.agentPreset,
          instructions,
          nativePolicy: await readMainNativePolicy(agent),
        })).digest('hex')
      },
      safe: async agent => {
        if (
          agent.status !== 'idle'
          || agent.inbox.nextStep.length !== 0
          || agent.inbox.nextTurn.length !== 0
          || (deps.admission.targetOperations.get(String(agent.id))?.size ?? 0) !== 0
        ) {
          throw new Error('Current main still owns accepted work.')
        }
        const questions = deps.ctx.sessionProjections.snapshot(agent.session, ['userQuestions']).values.userQuestions
        if ((questions?.active.length ?? 0) > 0) throw new Error('Current main still owns an unanswered native user question.')
        return deps.composition.ports.control.captureSettled(agent.id)
      },
      ensureManager: projectId => deps.ensureSessionManager(projectId),
      prepare: (envelope, agent, window, signal, assertValid) => continuityNative.prepare(envelope, agent, window, signal, {
        installPrepared: (created, ownership) => deps.installPreparedMainScope(created, ownership),
        activate: created => deps.activatePublishedMainScope(created),
        hold: host => { deps.membership.withheldMainHosts.add(host) },
        retain: handle => { deps.handles.set(String(handle.agent.id), handle) },
        assertValid,
      }),
      activate: prepared => deps.activatePublishedMainScope(prepared.handle.agent),
      abandon: (envelope, prepared) => continuityNative.abandon(envelope, prepared),
    },
    {
      debounceMs: deps.debounceMs,
      skipFirstTurnWhenSingleCarrier: deps.skipFirstTurnWhenSingleCarrier,
    },
  )

  const disposers = [
    onProjectTurnSettled(deps.ctx, fact => { continuity.onSettledTurn(fact) }),
    deps.ctx.on('session/event', (session, event) => {
      if (
        event.type !== 'turn/end'
        && event.type !== 'compaction/summary'
        && event.type !== 'compaction/end'
        && event.type !== 'projects/model-request-usage'
        && event.type !== 'session/title-llm-request'
      ) return
      const root = deps.membership.sourceDisposition.execution?.get(session.id)?.rootSessionId
      if (root === undefined || root === session.id) return
      const ownership = deps.membership.ownershipByHost.get(String(root))
      if (ownership?.kind === 'preparation') deps.features.notifyUsage(ownership.project.id)
    }),
    deps.ctx.on('session/event', (session, event) => {
      if (
        event.type !== 'model/selection'
        && event.type !== 'agent-preset/selected'
        && event.type !== 'permission/preset'
        && event.type !== 'sandbox/mode'
        && event.type !== 'approval/policy'
        && event.type !== 'plan/mode'
        && !(event.type === 'command/run' && event.data.name === 'plan')
      ) return
      const owner = deps.membership.ownershipByHost.get(String(session.id))
      if (owner?.kind === 'current' && owner.session.role === 'main') {
        continuity.invalidate(owner.project.id, owner.session.id, `native configuration: ${event.type}`)
      }
    }),
    onProjectCancelRequested(deps.ctx, ({ agent }) => {
      const owner = deps.membership.ownershipByHost.get(String(agent.id))
      if (owner?.kind === 'current' && owner.session.role === 'main') {
        continuity.invalidate(owner.project.id, owner.session.id, 'Stop', true)
      }
    }),
  ]
  const dispose = (): void => {
    for (const off of disposers.splice(0)) off()
  }

  return { continuityNative, continuity, dispose }
}

export function createCommunicationStack(deps: {
  readonly ctx: Context
  readonly store: ProjectStore
  readonly core: ProjectsCoreAccess
  readonly lifecycle: ProjectExecutionLifecycle
  readonly composition: ProjectsRuntimeComposition
  readonly admission: OperationAdmission
  readonly communicationAccess: (exec: ToolRunContext) => Promise<CommunicationAccess>
  readonly authorizeNew: (exec: ToolRunContext, access: CommunicationAccess) => Promise<void>
  readonly assertCommunicationTarget: (target: CommunicationEndpoint) => void
}): {
  readonly communicationTranscript: CommunicationTranscript
  readonly communicationQuery: CommunicationQuery
  readonly communicationSavedRead: CommunicationSavedRead
  readonly communication: CommunicationService
} {
  const communicationRepository = new CommunicationOperationRepository(deps.store)
  const communicationTranscript = new CommunicationTranscript(
    deps.ctx,
    (projectId, hostSessionId, signal) => deps.core.readNativeDirectory(projectId, hostSessionId, signal),
  )
  const communicationQuery = new CommunicationQuery(communicationRepository, communicationTranscript, deps.store)
  const visibleReader = new CommunicationVisibleReader({
    readDirectory: (projectId, hostSessionId, signal) => deps.core.readNativeDirectory(projectId, hostSessionId, signal),
    readSnapshot: (projectId, record, signal) => communicationTranscript.readSnapshot(projectId, record, signal),
    verifyAttachment: communicationAttachmentVerifier(deps.ctx),
  })
  const communicationSavedRead = new CommunicationSavedRead({
    ctx: deps.ctx,
    store: deps.store,
    core: deps.core,
    transcript: communicationTranscript,
    query: communicationQuery,
  })
  const communication = new CommunicationService(
    communicationRepository,
    communicationTranscript,
    new NativeInputPort(deps.ctx, {
      control: deps.composition.ports.control,
      assertTarget: target => deps.assertCommunicationTarget(target),
      canDrive: id => deps.lifecycle.canDrive(id),
    }),
    communicationQuery,
    {
      invocations: deps.composition.ports.invocations,
      access: exec => deps.communicationAccess(exec),
      authorizeNew: (exec, access) => deps.authorizeNew(exec, access),
      withTarget: (projectId, sessionId, operation, run) => deps.admission.withCurrentMainAdmission(projectId, sessionId, operation, async lease => {
        const target = await deps.store.findDispatchTarget(projectId, sessionId)
        if (target === undefined || (target.role !== 'main' && target.role !== 'execution') || target.hostSessionId !== lease.hostSessionId) {
          throw communicationError('COMMUNICATION_TARGET_UNAVAILABLE', 'The actual Project recipient is unavailable')
        }
        lease.assertCurrent()
        return deps.admission.withTargetOperation(lease.hostSessionId, () => run(communicationEndpoint(target), () => lease.assertCurrent()))
      }),
      replyHolders: async (projectId, sessionId) => {
        const session = await deps.store.getSession(projectId, sessionId)
        if (session === undefined || (session.role !== 'main' && session.role !== 'execution')) return []
        const holders: CommunicationSessionIdentity[] = []
        for (const carrier of await deps.store.listSessionCarriers(projectId, sessionId)) {
          if (carrier.header !== undefined) {
            holders.push({ hostSessionId: carrier.hostSessionId, sessionCreatedAt: carrier.header.createdAt })
            continue
          }
          if (carrier.sourceLifecycle.kind !== 'available') continue
          const directory = await deps.core.readNativeDirectory(projectId, carrier.hostSessionId)
          if (directory.readable) holders.push({ hostSessionId: carrier.hostSessionId, sessionCreatedAt: directory.sessionCreatedAt })
        }
        return holders
      },
      withHolder: (id, run) => deps.admission.withTargetOperation(id, run),
      resolveSources: input => visibleReader.resolveSources(input),
      sessionCreatedAt: async (projectId, hostSessionId) => {
        const directory = await deps.core.readNativeDirectory(projectId, hostSessionId)
        if (!directory.readable) throw communicationError('COMMUNICATION_TARGET_UNAVAILABLE', directory.reason)
        return directory.sessionCreatedAt
      },
    },
  )
  return { communicationTranscript, communicationQuery, communicationSavedRead, communication }
}

export function createDeletionService(deps: {
  readonly ctx: Context
  readonly store: ProjectStore
  readonly dataRoot: string
  readonly lifecycle: ProjectExecutionLifecycle
  readonly features: ProjectFeatureModules
  readonly core: ProjectsCoreAccess
  readonly composition: ProjectsRuntimeComposition
  readonly admission: OperationAdmission
  readonly memoryRuntime: ProjectMemoryRuntime
  readonly library: LibraryService
  readonly handles: Map<string, AgentHandle>
  readonly requireDetail: (projectId: string) => Promise<ProjectDetail>
  readonly prepareExecutionDeletionTarget: (
    projectId: string,
    sessionId: string,
    hostSessionId: string,
    preparation?: MainCarrierPreparation,
  ) => ProjectTargetDeletionCut
}): ProjectSourceDeletion {
  return new ProjectSourceDeletion(deps.ctx, deps.store, deps.dataRoot, deps.lifecycle, deps.features.settings, {
    nativeStorageDataRoot: deps.composition.paths.dataRoot,
    metadataCleanup: (target, action) => deps.core.withMetadataCleanup(target.projectId, target, scope => action(scope)),
    control: deps.composition.ports.control,
    creating: id => deps.admission.creatingRoots.get(id),
    scope: () => deps.composition.ports.control.deletionScope(),
    prepareProject: projectId => deps.admission.prepareProjectDeletion(projectId),
    prepareBackground: projectId => deps.memoryRuntime.batches.prepareDeletion(projectId),
    library: projectId => deps.library.prepareProjectDeletion(projectId),
    prepareTarget: (projectId, sessionId, hostSessionId, preparation) =>
      deps.prepareExecutionDeletionTarget(projectId, sessionId, hostSessionId, preparation),
    handle: id => deps.handles.get(id),
    detail: projectId => deps.requireDetail(projectId),
  })
}

export function communicationEndpoint(session: Pick<ProjectSession, 'id' | 'hostSessionId' | 'role' | 'title'>): CommunicationEndpoint {
  if (session.role !== 'main' && session.role !== 'execution') {
    throw communicationError('COMMUNICATION_WORK_SESSION_REQUIRED', 'Memory Bot is not a communication endpoint')
  }
  return { sessionId: session.id, hostSessionId: session.hostSessionId, role: session.role, title: session.title }
}

export interface WiredRuntimeSubsystems {
  readonly membershipIndex: MembershipIndex
  readonly admission: OperationAdmission
  readonly core: ProjectsCoreAccess
  readonly lifecycle: ProjectExecutionLifecycle
  readonly library: LibraryService
  readonly memory: ProjectMemoryService
  readonly backgroundBots: BackgroundBotManager
  readonly memoryRuntime: ProjectMemoryRuntime
  readonly scheduleRuntime: ProjectScheduleRuntime
  readonly features: ProjectFeatureModules
  readonly historyReader: ProjectHistoryReader
  readonly continuityHistory: MainContinuityHistory
  readonly sessionManager: MainSessionManager
  readonly continuityNative: MainContinuityNative
  readonly continuity: MainContinuityRuntime
  readonly disposeContinuityListeners: () => void
  readonly communicationTranscript: CommunicationTranscript
  readonly communicationQuery: CommunicationQuery
  readonly communicationSavedRead: CommunicationSavedRead
  readonly communication: CommunicationService
  readonly communicationAccess: (exec: ToolRunContext) => Promise<CommunicationAccess>
  readonly scopeInstaller: AgentScopeInstaller
  readonly deletion: ProjectSourceDeletion
}

/** Wires all runtime domain modules and subsystem port adapters in dependency order. */
export function wireRuntimeSubsystems(deps: {
  readonly ctx: Context
  readonly dataRoot: string
  readonly store: ProjectStore
  readonly composition: ProjectsRuntimeComposition
  readonly handles: Map<string, AgentHandle>
  readonly lifecycleDetailListeners: ReadonlySet<(snapshot: ProjectSnapshot) => void>
  readonly toolRuntime: ProjectToolRuntime & ProjectControlToolRuntime
  readonly originalRecording?: { readonly streamCheckpointBytes: number; readonly streamCheckpointIntervalMs: number }
  readonly memoryModel?: AgentOptions
  readonly sessionManagerModel?: AgentOptions
  readonly sessionManagerTimeoutMs?: number
  readonly sessionManagerDebounceMs?: number
  readonly sessionManagerSkipFirstTurnWhenSingleCarrier?: boolean
  readonly isDisposed: () => boolean
  readonly hasCatalogSubscription: () => boolean
  readonly assertReady: () => void
  readonly assertInitializing: () => void
  readonly requireProject: (projectId: string) => Promise<Project>
  readonly requireDetail: (projectId: string) => Promise<ProjectDetail>
  readonly snapshot: (projectId: string) => Promise<ProjectSnapshot>
  readonly historyForProject: (projectId: string, args: HistoryArgs, signal: AbortSignal) => Promise<JsonValue>
  readonly prepareHistoryReadFor: (
    exec: ToolRunContext,
    args: HistoryArgs,
    authorize: (next: ToolRunContext) => Promise<{ projectId: string }>,
  ) => Promise<PreparedToolRead>
  readonly prepareHistoryContent: (
    projectId: string,
    exec: ToolRunContext,
    args: ProjectHistoryContentRequest,
  ) => Promise<PreparedProjectHistoryContent>
  readonly authorizeNewCommunication: (exec: ToolRunContext, access: CommunicationAccess) => Promise<void>
  readonly invocationInputs: (
    agent: Agent,
    snapshot: ProjectSnapshot | undefined,
    claimed?: readonly ProjectInvocationInput[],
  ) => ProjectInvocationInput[]
  readonly prepareExecutionDeletionTarget: (
    projectId: string,
    sessionId: string,
    hostSessionId: string,
    preparation?: MainCarrierPreparation,
  ) => ProjectTargetDeletionCut
}): WiredRuntimeSubsystems {
  const membershipIndex = new MembershipIndex({
    publishDisposition: snapshot => deps.composition.ports.read.publishDisposition(snapshot),
    sourceEntries: (session, projectArchived) => lifecycle.sourceEntries(session, projectArchived),
  })
  const admission: OperationAdmission = new OperationAdmission({
    membership: membershipIndex,
    store: deps.store,
    isDisposed: deps.isDisposed,
    assertInitializing: deps.assertInitializing,
    prepareProjectInstructionsDeletion: projectId => features.settings.prepareProjectInstructionsDeletion(projectId),
    suspendContinuity: projectId => continuity.suspend(projectId),
    resumeContinuity: projectId => continuity.resume(projectId),
  })
  deps.ctx.effect(() => deps.composition.ports.control.registerInputAdmission({
    assert: (id, operation) => admission.mainAdmission.assertExact(String(id), operation),
    accept: (id, operation) => admission.mainAdmission.acceptExact(String(id), operation),
  }), 'projects.main-admission')
  const core = new ProjectsCoreAccess(
    deps.ctx,
    deps.store,
    deps.dataRoot,
    id => admission.assertTargetAdmitting(id),
    projectId => { if (admission.projectDeletionCuts.has(projectId)) throw new Error('项目正在删除，内容不可用。') },
    deps.composition.ports.invocations,
  )
  const lifecycle = createLifecycleRuntime({
    ctx: deps.ctx,
    store: deps.store,
    composition: deps.composition,
    membership: membershipIndex,
    admission,
    lifecycleDetailListeners: deps.lifecycleDetailListeners,
    hasCatalogSubscription: deps.hasCatalogSubscription,
    suspendBackground: projectId => Promise.all([memoryRuntime.batches.suspend(projectId, 'archive'), continuity.suspend(projectId)]),
    resumeBackground: projectId => { memoryRuntime.batches.resume(projectId); continuity.resume(projectId) },
    scheduleNow: () => scheduleRuntime.currentTime(),
    scheduleCaptureBoundary: () => scheduleRuntime.captureBoundary(),
    scheduleHint: () => scheduleRuntime.hint(),
  })
  const library = new LibraryService({ store: new LibraryStore(deps.dataRoot), core: libraryCorePort(core), files: core })
  const memory = new ProjectMemoryService(memoryCorePort(core))
  const backgroundBots = new BackgroundBotManager({
    ctx: deps.ctx,
    dataRoot: deps.dataRoot,
    store: deps.store,
    lifecycle,
    composition: deps.composition,
    admission,
    handles: deps.handles,
    memoryModel: deps.memoryModel,
    sessionManagerModel: deps.sessionManagerModel,
    isDisposed: deps.isDisposed,
    assertReady: deps.assertReady,
    assertInitializing: deps.assertInitializing,
    requireProject: deps.requireProject,
    installProjectAgentScope: (agent, membership) => scopeInstaller.installProjectAgentScope(agent, membership),
  })
  const memoryRuntime = createMemoryRuntime({
    ctx: deps.ctx,
    store: deps.store,
    core,
    memory,
    composition: deps.composition,
    ensureMemoryBot: projectId => backgroundBots.ensureMemoryBot(projectId),
    historyForProject: deps.historyForProject,
    prepareHistoryReadFor: deps.prepareHistoryReadFor,
    prepareHistoryContent: deps.prepareHistoryContent,
    publishMemoryNotice: notice => backgroundBots.publishMemoryNotice(notice),
  })
  const scheduleRuntime = createScheduleRuntime({
    ctx: deps.ctx,
    dataRoot: deps.dataRoot,
    store: deps.store,
    core,
    lifecycle,
    composition: deps.composition,
    membership: membershipIndex,
    admission,
    isDisposed: deps.isDisposed,
    installProjectAgentScope: (agent, membership) => scopeInstaller.installProjectAgentScope(agent, membership),
    resolveScheduleAccess: request => features.resolveScheduleAccess(request),
  })
  const features: ProjectFeatureModules = new ProjectFeatureModules(
    deps.ctx,
    core,
    library,
    memory,
    deps.dataRoot,
    scheduleRuntime,
    () => scheduleRuntime.currentTime(),
    request => {
      const session = membershipIndex.snapshotsByProjectId.get(request.projectId)?.sessions.find(row => row.id === request.sessionId)
      if (session?.role !== 'main') return undefined
      const lease = admission.mainAdmission.acceptExact(session.hostSessionId, 'main-instructions')
      return lease === undefined ? undefined : () => lease.release()
    },
  )
  const historyReader = new ProjectHistoryReader(
    deps.ctx,
    projectId => deps.store.listRetainedSessionSources(projectId),
    (id, projectId) => core.readSessionSource(id, projectId),
    id => admission.assertTargetAdmitting(id),
    projectId => deps.store.listRetainedSessionSources(projectId),
  )
  const continuityHistory = new MainContinuityHistory({ store: deps.store, core, history: historyReader })
  const sessionManager = createSessionManager({ ctx: deps.ctx, core, continuityHistory, features, memory, composition: deps.composition })
  const { continuityNative, continuity, dispose: disposeContinuityListeners } = createContinuityRuntime({
    ctx: deps.ctx,
    store: deps.store,
    admission,
    membership: membershipIndex,
    continuityHistory,
    sessionManager,
    features,
    composition: deps.composition,
    handles: deps.handles,
    timeoutMs: deps.sessionManagerTimeoutMs ?? 60_000,
    debounceMs: deps.sessionManagerDebounceMs,
    skipFirstTurnWhenSingleCarrier: deps.sessionManagerSkipFirstTurnWhenSingleCarrier,
    ensureSessionManager: projectId => backgroundBots.ensureSessionManager(projectId),
    installPreparedMainScope: (created, ownership) => scopeInstaller.installPreparedMainScope(created, ownership),
    activatePublishedMainScope: created => scopeInstaller.activatePublishedMainScope(created),
  })
  /** Query access is a real retained Project binding, independent of the original turn or target lifetime. */
  const communicationAccess = async (exec: ToolRunContext): Promise<CommunicationAccess> => {
    const agent = exec.agent
    if (agent === undefined) throw communicationError('COMMUNICATION_PROJECT_ACCESS_REQUIRED', 'A real Project session caller is required')
    const hostId = String(agent.id)
    const projectId = membershipIndex.ownershipByHost.get(hostId)?.project.id
      ?? membershipIndex.membershipsByHostSessionId.get(hostId)?.project.id
    const retained = await deps.store.findSessionSourceByHostSessionId(hostId, projectId === undefined ? undefined : { projectId })
    if (retained === undefined || retained.projectDeletion || (retained.role !== 'main' && retained.role !== 'execution')) {
      throw communicationError('COMMUNICATION_PROJECT_ACCESS_REQUIRED', 'The caller has no retained work-session binding in an available Project')
    }
    const invocation = deps.composition.ports.invocations.get(exec)
    if (invocation !== undefined && (String(invocation.sessionId) !== String(agent.id) || invocation.sessionCreatedAt !== agent.session.header.createdAt)) {
      throw communicationError('COMMUNICATION_INVOCATION_INVALID', 'Invocation and actual caller identity do not match')
    }
    return { projectId: retained.projectId, sender: communicationEndpoint(retained), agent }
  }
  const assertCommunicationTarget = (target: CommunicationEndpoint): void => {
    admission.assertTargetAdmitting(target.hostSessionId)
    const current = membershipIndex.membershipsByHostSessionId.get(target.hostSessionId)
    if (deps.isDisposed() || current?.session.id !== target.sessionId || current.session.role !== target.role) {
      throw communicationError('COMMUNICATION_TARGET_UNAVAILABLE', 'The original recipient is unavailable; it was not recreated')
    }
  }
  const { communicationTranscript, communicationQuery, communicationSavedRead, communication } = createCommunicationStack({
    ctx: deps.ctx,
    store: deps.store,
    core,
    lifecycle,
    composition: deps.composition,
    admission,
    communicationAccess,
    authorizeNew: deps.authorizeNewCommunication,
    assertCommunicationTarget,
  })
  const scopeInstaller = new AgentScopeInstaller({
    ctx: deps.ctx,
    dataRoot: deps.dataRoot,
    store: deps.store,
    core,
    library,
    memory,
    memoryRuntime,
    features,
    lifecycle,
    sessionManager,
    continuityHistory,
    communicationTranscript,
    composition: deps.composition,
    membership: membershipIndex,
    admission,
    toolRuntime: deps.toolRuntime,
    originalRecording: deps.originalRecording,
    memoryModel: deps.memoryModel,
    sessionManagerModel: deps.sessionManagerModel,
    isDisposed: deps.isDisposed,
    snapshot: deps.snapshot,
    invocationInputs: deps.invocationInputs,
    currentScheduleTarget: target => currentScheduleTargetStatus(target, membershipIndex, admission, lifecycle),
  })
  const deletion = createDeletionService({
    ctx: deps.ctx,
    store: deps.store,
    dataRoot: deps.dataRoot,
    lifecycle,
    features,
    core,
    composition: deps.composition,
    admission,
    memoryRuntime,
    library,
    handles: deps.handles,
    requireDetail: deps.requireDetail,
    prepareExecutionDeletionTarget: deps.prepareExecutionDeletionTarget,
  })
  return {
    membershipIndex, admission, core, lifecycle, library, memory, backgroundBots, memoryRuntime, scheduleRuntime,
    features, historyReader, continuityHistory, sessionManager, continuityNative, continuity, disposeContinuityListeners,
    communicationTranscript, communicationQuery, communicationSavedRead, communication, communicationAccess,
    scopeInstaller, deletion,
  }
}
