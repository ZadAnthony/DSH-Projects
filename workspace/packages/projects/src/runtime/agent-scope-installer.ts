import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

import { snapshotCodec } from '../communication/contract.ts'
import type { CommunicationTranscript } from '../communication/transcript.ts'
import type { CommunicationSnapshotV1 } from '../communication/types.ts'
import type { MainContinuityHistory } from '../continuity/history.ts'
import type { MainSessionManager } from '../continuity/manager.ts'
import type { ProjectsCoreAccess } from '../core/core-access.ts'
import type { ProjectExecutionLifecycle } from '../core/lifecycle-runtime.ts'
import { installOverviewTools } from '../features/overview/index.ts'
import { coordinateSchedulePending, hasSchedulePending } from '../features/schedule/pending.ts'
import type { ScheduleRuntimeTarget } from '../features/schedule/runtime.ts'
import { ProjectScheduleStore } from '../features/schedule/store.ts'
import { installScheduleTools } from '../features/schedule/tools.ts'
import {
  installExecutionFailureNotices,
  type ExecutionFailureDeliveryResult,
  type ProjectExecutionFailureMessageSource,
} from '../harness/execution-failure-notice.ts'
import { installInstructionTools } from '../harness/instruction-tools.ts'
import { installProjectControlTools, type ProjectControlToolRuntime } from '../harness/project-control-tools.ts'
import { installProjectRequestContext } from '../harness/project-request-context.ts'
import { installProjectTools, type ProjectToolRuntime } from '../harness/project-tools.ts'
import { installProjectWorkTools } from '../harness/project-work-tools.ts'
import { initialSessionInstructions, projectBindingIdentityPrompt, projectRolePrompt } from '../harness/roles.ts'
import type { LibraryService } from '../library/library-service.ts'
import { installLibraryTools } from '../library/library-tools.ts'
import type { ProjectMemoryRuntime } from '../memory/memory-bot-runtime.ts'
import type { ProjectMemoryService } from '../memory/memory-service.ts'
import { installMemoryTools } from '../memory/memory-tools.ts'
import type { ProjectInvocationInput } from '../public-types.ts'
import type { ProjectStore } from '../records/records.ts'
import type {
  Project,
  ProjectHostOwnership,
  ProjectMembership,
  ProjectSession,
  ProjectSnapshot,
  SourceRef,
} from '../records/records-types.ts'
import { userInputTiming } from '../shared/input-timing.ts'
import { nativeProjectSourceKey } from '../shared/native-source.ts'
import type { NativeProjectSource } from '../sources/source-reader.ts'
import { clearSessionSourceHandles } from '../sources/source-handles.ts'
import { PendingInputCoordinationError } from '../stock/control/identity.ts'
import { installMainDelegationPolicy } from '../stock/main-delegation.ts'
import type { ProjectsRuntimeComposition } from '../stock/project-ports.ts'
import { onProjectInboxClaimed } from '../stock/request/harness.ts'
import { carrierSessions, type MembershipIndex } from './membership-index.ts'
import type { OperationAdmission } from './operation-admission.ts'
import type { ProjectFeatureModules } from './project-features.ts'

export interface AgentScopeInstallerDeps {
  readonly ctx: Context
  readonly dataRoot: string
  readonly store: ProjectStore
  readonly core: ProjectsCoreAccess
  readonly library: LibraryService
  readonly memory: ProjectMemoryService
  readonly memoryRuntime: ProjectMemoryRuntime
  readonly features: ProjectFeatureModules
  readonly lifecycle: ProjectExecutionLifecycle
  readonly sessionManager: MainSessionManager
  readonly continuityHistory: MainContinuityHistory
  readonly communicationTranscript: CommunicationTranscript
  readonly composition: ProjectsRuntimeComposition
  readonly membership: MembershipIndex
  readonly admission: OperationAdmission
  readonly toolRuntime: ProjectToolRuntime & ProjectControlToolRuntime
  readonly originalRecording?: { readonly streamCheckpointBytes: number; readonly streamCheckpointIntervalMs: number }
  readonly memoryModel?: AgentOptions
  readonly sessionManagerModel?: AgentOptions
  readonly isDisposed: () => boolean
  readonly snapshot: (projectId: string) => Promise<ProjectSnapshot>
  readonly invocationInputs: (
    agent: Agent,
    snapshot: ProjectSnapshot | undefined,
    claimed?: readonly ProjectInvocationInput[],
  ) => ProjectInvocationInput[]
  readonly currentScheduleTarget: (target: ScheduleRuntimeTarget) => {
    projectArchived: boolean
    sessionArchived: boolean
    projectRestoredAt?: string
    sessionRestoredAt?: string
  }
}

/** Installs Agent scopes, role prompts, tools, listeners, and execution-failure delivery. */
export class AgentScopeInstaller {
  private readonly installedScopes = new WeakSet<Agent>()
  private readonly installedScopeModes = new WeakMap<Agent, 'prepared' | 'current'>()

  constructor(private readonly deps: AgentScopeInstallerDeps) {}

  /** Factory setup receives only the exact Agent created inside this graph. */
  async installAgent(agent: Agent): Promise<void> {
    const ownership = await this.resolveAgentOwnership(agent)
    if (ownership?.kind === 'preparation') {
      if (ownership.preparation.toHeader === undefined) {
        // This exact reserved create has not run caller.setup yet. Its owner
        // confirms the real header there before installing the prepared scope.
        this.deps.composition.ports.recording.install(
          agent,
          this.deps.originalRecording ?? { streamCheckpointBytes: 4096, streamCheckpointIntervalMs: 1000 },
        )
        return
      }
      await this.installPreparedMainScope(agent, ownership)
      return
    }
    // Native children inherit their root's scope/preset; they do not become logical work sessions.
    if (ownership === undefined && agent.session.header.parentSession !== undefined) {
      this.deps.composition.ports.recording.install(
        agent,
        this.deps.originalRecording ?? { streamCheckpointBytes: 4096, streamCheckpointIntervalMs: 1000 },
      )
      return
    }
    if (ownership === undefined) throw new Error('Factory Agent has no saved Project membership')
    await this.installProjectAgentScope(agent, {
      project: ownership.project,
      session: {
        ...ownership.session,
        hostSessionId: ownership.carrier.hostSessionId,
        sourceLifecycle: ownership.carrier.sourceLifecycle,
        ownedLifecycle: ownership.carrier.ownedLifecycle,
      },
    })
  }

  private async resolveAgentOwnership(agent: Agent): Promise<ProjectHostOwnership | undefined> {
    const id = String(agent.id)
    const persistence = this.deps.ctx.sessionPersistence as import('../stock/persistence/index.ts').ProjectSessionPersistence | undefined
    const persistedOwner = typeof persistence?.resolveOwner === 'function'
      ? await persistence.resolveOwner(agent.id)
      : undefined
    const indexedProjectId = persistedOwner?.projectId
      ?? this.deps.membership.membershipsByHostSessionId.get(id)?.project.id
      ?? this.findSnapshotProjectId(id)
    return this.deps.store.resolveHostOwnership(
      id,
      persistedOwner ?? (indexedProjectId === undefined ? undefined : { projectId: indexedProjectId }),
    )
  }

  private findSnapshotProjectId(hostSessionId: string): string | undefined {
    for (const snapshot of this.deps.membership.snapshotsByProjectId.values()) {
      for (const session of snapshot.sessions) {
        if (session.hostSessionId === hostSessionId) return snapshot.project.id
        if (session.carriers?.some(carrier => carrier.hostSessionId === hostSessionId)) return snapshot.project.id
        if (session.mainPreparations?.some(prep => prep.toHostSessionId === hostSessionId && prep.state !== 'committed')) return snapshot.project.id
      }
    }
    return undefined
  }

  /** Install static identity plus a synchronous view over committed Project records. */
  async installProjectAgentScope(agent: Agent, membership: ProjectMembership, prepared = false): Promise<void> {
    if (this.installedScopes.has(agent)) {
      if (
        !prepared
        && (this.installedScopeModes.get(agent) === 'prepared' || this.deps.membership.withheldMainHosts.has(String(agent.id)))
      ) {
        await this.ensureMainCarrierActivated(agent)
      }
      return
    }
    this.installedScopes.add(agent)
    this.installedScopeModes.set(agent, prepared ? 'prepared' : 'current')
    const disposers: Array<() => unknown> = []
    try {
      if (membership.session.role === 'main') disposers.push(installMainDelegationPolicy(agent))
      const recording = this.deps.originalRecording ?? { streamCheckpointBytes: 4096, streamCheckpointIntervalMs: 1000 }
      if (
        !Number.isSafeInteger(recording.streamCheckpointBytes) || recording.streamCheckpointBytes < 1
        || !Number.isSafeInteger(recording.streamCheckpointIntervalMs) || recording.streamCheckpointIntervalMs < 1
      ) {
        throw new Error('Projects original recording policy must contain positive integer limits.')
      }
      this.deps.composition.ports.recording.install(agent, recording)
      this.deps.lifecycle.install(agent, prepared)
      if (prepared) {
        disposers.push(agent.ctx.tools.guard(() =>
          this.installedScopeModes.get(agent) === 'prepared' ? 'Prepared main has no business execution authority.' : undefined,
        ))
      }
      // 未固定模型的来源只保留原停止责任，不安装工作能力或触发说明初始化。
      if (this.deps.membership.modelInitializationErrors.has(agent.id)) return
      if (!prepared) await this.confirmCarrierHeader(agent, membership)
      // 用量属于每个真实Projects会话；Bot结算只通知视图，不触发工作活动或清理工作输入。
      const disposeUsage = agent.ctx.on('session/event', (session, event) => {
        if (session !== agent.session) return
        if (
          event.type === 'turn/end'
          || event.type === 'compaction/summary'
          || event.type === 'compaction/end'
          || event.type === 'projects/model-request-usage'
          || event.type === 'session/title-llm-request'
        ) {
          this.deps.features.notifyUsage(membership.project.id)
        }
      })
      disposers.push(disposeUsage)
      if (membership.session.role === 'session-manager' || membership.session.role === 'memory') {
        const route = membership.session.role === 'memory' ? this.deps.memoryModel : this.deps.sessionManagerModel
        if (!route?.provider || !route.model) throw new Error('后台模型route尚未明确配置。')
        // 后台配置在step准备前成为Agent选择，冷恢复也不沿用工作会话的选择。
        agent.model.select({
          provider: route.provider,
          model: route.model,
          ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
        })
        disposers.push(agent.ctx.on('agent/request', async (_payload, next) => {
          const { maxTokens: _limit, ...config } = await next()
          if (config.provider !== route.provider || config.model !== route.model || config.reasoningEffort !== route.reasoningEffort) {
            throw new Error('后台请求与其已固定的模型选择不一致。')
          }
          return { ...config, ...(route.maxTokens === undefined ? {} : { maxTokens: route.maxTokens }) }
        }))
      }
      if (membership.session.role === 'session-manager') {
        agent.ctx.effect(() => this.deps.sessionManager.install(agent, membership), 'projects.session-manager')
        return
      }
      if (membership.session.role === 'memory') {
        agent.ctx.effect(() => this.deps.memoryRuntime.installBot(agent, membership), 'projects.memory-bot')
        return
      }
      const workRole = membership.session.role
      // Initialize native replay once at installation, not while constructing each request's finite source window.
      this.deps.composition.ports.inputTiming.stateOf(agent.session)
      let deferredInstructionInitialization = this.deps.lifecycle.isCloseOnly(String(agent.id))
      // 冷关闭只安装停止责任；恢复后复用此scope时，初始化延到首次真实请求。
      if (!prepared && !deferredInstructionInitialization) {
        await this.deps.features.settings.initializeExistingSessionInstructions(
          { projectId: membership.project.id, sessionId: membership.session.id },
          initialSessionInstructions(workRole),
        )
      }
      // 只投影这个窗口里的来源定位；正文仍由原生 inbox/session 唯一持有。
      const claimedInputs = new Map<string, ProjectInvocationInput>()
      disposers.push(onProjectInboxClaimed(agent, ({ message }) => {
        const snapshot = this.deps.membership.snapshotsByProjectId.get(membership.project.id)
        if (snapshot === undefined) return
        const input = buildInvocationInput(this.deps.composition, agent, message, snapshot)
        if (input !== undefined) claimedInputs.set(String(message.id), input)
      }))
      disposers.push(agent.ctx.on('session/event', (session, event) => {
        if (session !== agent.session) return
        if (event.type === 'user/message') claimedInputs.delete(String(event.data.id))
        if (event.type === 'turn/end') {
          claimedInputs.clear()
          if (event.data.reason.kind === 'completed') {
            this.deps.memoryRuntime.activity(membership.project.id, { kind: 'natural-end' })
          }
        }
      }))
      disposers.push(installProjectRolePrompt(agent.ctx, membership.project, membership.session))
      const request = { projectId: membership.project.id, sessionId: membership.session.id }
      const overview = this.deps.features.overview({ kind: 'session', sessionId: membership.session.id, role: membership.session.role })
      disposers.push(installProjectRequestContext(agent, membership, {
        memory: this.deps.memory,
        projectFilesRoot: join(this.deps.dataRoot, membership.project.id, 'artifacts'),
        readSnapshot: () => this.deps.store.getSnapshot(membership.project.id),
        readOverview: () => overview.readContext(request),
        prepareSessionInstructions: async signal => {
          if (deferredInstructionInitialization) {
            await this.deps.features.settings.initializeExistingSessionInstructions(
              { ...request, signal },
              initialSessionInstructions(workRole),
            )
            deferredInstructionInitialization = false
          }
          return this.deps.features.settings.prepareSessionInstructions({ ...request, signal })
        },
        prepareProjectInstructions: signal =>
          this.deps.features.settings.prepareProjectInstructions({ projectId: membership.project.id, signal }),
        invocationInputs: snapshot => this.deps.invocationInputs(agent, snapshot, [...claimedInputs.values()]),
        communication: {
          readSnapshot: (projectId, record, signal) => this.deps.communicationTranscript.readSnapshot(projectId, record, signal),
        },
        ...(membership.session.role === 'main'
          ? { mainHistory: (history, capacity, signal) => this.deps.continuityHistory.fitImported(history, capacity, signal) }
          : {}),
      }))
      disposers.push(() => clearSessionSourceHandles(agent))
      disposers.push(installOverviewTools(agent, {
        resolveCall: async exec => {
          const scope = await this.deps.core.forTool(exec, 'project_overview')
          if (scope.role !== 'main' && scope.role !== 'execution') throw new Error('后台记忆不维护整体看板。')
          return {
            service: this.deps.features.overview({
              kind: 'session',
              sessionId: scope.session.id,
              hostSessionId: scope.hostSessionId,
              role: scope.role,
            }, exec.signal),
            request: { projectId: scope.project.id },
          }
        },
      }, workRole))
      disposers.push(installProjectTools(agent, this.deps.toolRuntime, workRole))
      disposers.push(installProjectWorkTools(agent, {
        run: (exec, toolName, action) => this.deps.admission.acceptProjectOperation(membership.project.id, async () => {
          const scope = await this.deps.core.forTool(exec, toolName)
          if (scope.project.id !== membership.project.id) throw new Error('工作工具项目归属已变化。')
          return action(scope)
        }),
        updateName: (projectId, name, expectedRevision) => this.deps.store.updateProject(projectId, { name }, { expectedRevision }),
        queryUsage: (query, signal) => this.deps.features.usage.query(query, signal),
      }, workRole))
      disposers.push(installProjectControlTools(agent, this.deps.toolRuntime, workRole))
      disposers.push(installInstructionTools(agent, {
        service: this.deps.features.settings,
        resolveRequest: async exec => {
          const scope = await this.deps.core.forTool(exec, 'project_instructions')
          if (scope.role !== 'main' && scope.role !== 'execution') throw new Error('后台记忆不读取或修改工作会话指令。')
          return { projectId: scope.project.id, sessionId: scope.session.id, hostSessionId: scope.hostSessionId, role: scope.role }
        },
      }))
      disposers.push(installScheduleTools(agent, {
        resolveCall: async exec => {
          const scope = await this.deps.core.forTool(exec, 'project_schedule')
          if (scope.role !== 'main' && scope.role !== 'execution') throw new Error('后台记忆不管理或运行定时任务。')
          return { service: this.deps.features.schedule, request: this.deps.features.scheduleToolRequest(scope.project.id, exec) }
        },
      }))
      disposers.push(installLibraryTools(agent, {
        service: this.deps.library,
        resolveRequest: async exec => {
          const scope = await this.deps.core.forTool(exec, 'project_library')
          return { projectId: scope.project.id, sessionId: scope.session.id, hostSessionId: scope.hostSessionId }
        },
        sourceForCall: async exec => {
          const scope = await this.deps.core.forTool(exec, 'project_library')
          const source = scope.invocationSources.find(source => source.kind === 'native-event' && source.toolCallId === String(exec.callId))
          if (source?.kind !== 'native-event') throw new Error('资料引用缺少本次真实工具事件来源。')
          return source
        },
      }))
      disposers.push(installMemoryTools(agent, {
        service: this.deps.memory,
        requests: this.deps.memoryRuntime.requests,
        resolveRequest: async exec => {
          const scope = await this.deps.core.forTool(exec, 'project_memory')
          return { projectId: scope.project.id, actor: { kind: 'session', hostSessionId: scope.hostSessionId } }
        },
      }))
      if (membership.session.role === 'execution') {
        const failureNotice = installExecutionFailureNotices(agent, {
          projectId: membership.project.id,
          sessionId: membership.session.id,
          hostSessionId: String(agent.id),
          role: membership.session.role,
        }, {
          canNotify: () => !this.deps.isDisposed(),
          deliver: (source, message) => this.deliverExecutionFailure(source, message),
          observed: observation => {
            const result = JSON.stringify({
              projectId: observation.source.projectId,
              sessionId: observation.source.sessionId,
              run: observation.source.run,
              messageId: observation.messageId,
              delivery: observation.delivery,
            })
            if (observation.delivery.insertion !== 'inserted' || observation.delivery.persistence !== 'flushed') {
              this.deps.ctx.logger.warn(`projects: system failure notice delivery unconfirmed: ${result}`)
            } else {
              this.deps.ctx.logger.info(`projects: system failure notice transport: ${result}`)
            }
          },
        })
        disposers.push(failureNotice.dispose)
        agent.ctx.effect(() => failureNotice.dispose, 'projects.execution-failure-notice')
      }
      // 原factory maintenance包围本回调；在首次claim前协调，不能等到模型步骤。
      if (hasSchedulePending(agent) && !this.deps.lifecycle.isCloseOnly(String(agent.id))) {
        try {
          await this.deps.admission.withTargetOperation(String(agent.id), async () => {
            const scope = { projectId: membership.project.id, sessionId: membership.session.id, hostSessionId: String(agent.id) }
            const target: ScheduleRuntimeTarget = {
              ...scope,
              id: membership.session.id,
              projectDirectory: join(this.deps.dataRoot, membership.project.id),
              role: membership.session.role === 'main' ? 'main' : 'execution',
              title: membership.session.title,
              archived: membership.session.archived,
            }
            const effect = await new ProjectScheduleStore(scope.projectId, target.projectDirectory).readWith(state => {
              const current = this.deps.currentScheduleTarget(target)
              if (this.deps.isDisposed() || current.projectArchived || current.sessionArchived) throw new Error('原目标已停止接纳工作。')
              return coordinateSchedulePending(agent, scope, state)
            })
            if (effect.kind === 'unconfirmed' || effect.kind === 'not-connected') throw new Error(effect.error ?? '待执行修改未确认。')
            if (!await this.deps.ctx.sessions.flush(agent.session)) throw new Error('待执行修改保存未确认。')
          })
        } catch (error) {
          if (this.deps.isDisposed() || !this.deps.lifecycle.canDrive(String(agent.id))) throw error
          throw new PendingInputCoordinationError('定时待执行修改未确认；原输入保留，当前目标未启动。', { cause: error })
        }
      }
    } catch (error: unknown) {
      this.installedScopes.delete(agent)
      this.installedScopeModes.delete(agent)
      for (const dispose of disposers.toReversed()) {
        try { dispose() } catch { /* Best-effort rollback of registered scope disposers. */ }
      }
      throw error
    }
  }

  /** Preparation uses its real Store ownership; lifecycle and header confirmation are explicit modes. */
  async installPreparedMainScope(agent: Agent, ownership: Extract<ProjectHostOwnership, { kind: 'preparation' }>): Promise<void> {
    if (
      ownership.preparation.toHeader?.id !== agent.id
      || ownership.preparation.toHeader.createdAt !== agent.session.header.createdAt
      || ownership.session.role !== 'main'
    ) {
      throw new Error('Prepared scope requires its exact confirmed native creation.')
    }
    this.deps.membership.withheldMainHosts.add(String(agent.id))
    const scope = { project: ownership.project, session: { ...ownership.session, hostSessionId: String(agent.id) } }
    await this.installProjectAgentScope(agent, scope, true)
  }

  /** Publication is the authority; installed preparation must explicitly transition to current. */
  async activatePublishedMainScope(agent: Agent): Promise<void> {
    const owner = await this.resolveAgentOwnership(agent)
    if (owner?.kind !== 'current' || owner.carrier.header?.createdAt !== agent.session.header.createdAt) {
      throw new Error('Published current creation identity is unavailable.')
    }
    if (this.installedScopeModes.get(agent) !== 'prepared' && this.installedScopeModes.get(agent) !== 'current') {
      throw new Error('Published main scope was not installed.')
    }
    let snapshot: ProjectSnapshot
    try {
      snapshot = await this.deps.store.getSnapshot(owner.project.id)
    } catch (error) {
      // Store.resolveHostOwnership already confirmed this exact carrier is committed current on disk.
      // Never leave an already-committed current main carrier permanently blocked by withheldMainHosts.
      this.installedScopeModes.set(agent, 'current')
      this.deps.membership.withheldMainHosts.delete(String(agent.id))
      try {
        this.deps.membership.publishCatalogSnapshot()
      } catch (publicationError) {
        this.deps.ctx.logger.warn('projects: catalog publication failed while recovering committed main carrier', publicationError)
      }
      throw error
    }
    const committedSession = snapshot.sessions.find(row => row.id === owner.session.id)
    const committedCarrier = committedSession?.carriers?.find(row => row.isCurrent)
    if (committedCarrier?.hostSessionId !== String(agent.id) || committedCarrier.header?.createdAt !== agent.session.header.createdAt) {
      throw new Error('Published current creation identity is unavailable.')
    }
    // Transition mode and clear withholding BEFORE publishing the catalog snapshot so the
    // committed current main carrier is never bricked if a catalog listener throws.
    this.installedScopeModes.set(agent, 'current')
    this.deps.membership.withheldMainHosts.delete(String(agent.id))
    try {
      this.deps.membership.replaceProjectMembership(snapshot)
    } catch (error) {
      this.deps.ctx.logger.warn('projects: catalog publication failed after committed main activation; keeping committed carrier active', error)
      throw error
    }
  }

  /** Lazy recovery seam: if an already-installed prepared carrier is confirmed committed current on disk, activate it. */
  async ensureMainCarrierActivated(agent: Agent): Promise<boolean> {
    if (this.installedScopeModes.get(agent) !== 'prepared' && !this.deps.membership.withheldMainHosts.has(String(agent.id))) {
      return true
    }
    const owner = await this.resolveAgentOwnership(agent)
    if (owner?.kind !== 'current' || owner.session.role !== 'main' || owner.carrier.header?.createdAt !== agent.session.header.createdAt) {
      return false
    }
    await this.activatePublishedMainScope(agent)
    return true
  }

  async confirmCarrierHeader(agent: Agent, membership: ProjectMembership): Promise<void> {
    const owner = await this.deps.store.resolveHostOwnership(String(agent.id), {
      projectId: membership.project.id,
      logicalSessionId: membership.session.id,
    })
    const binding = owner === undefined || owner.kind === 'preparation' ? undefined : owner
    if (binding === undefined || binding.project.id !== membership.project.id || binding.session.id !== membership.session.id) {
      throw new Error('Projects recording requires the exact durable carrier binding.')
    }
    if (binding.carrier.header !== undefined) {
      if (binding.carrier.header.id !== agent.session.header.id || binding.carrier.header.createdAt !== agent.session.header.createdAt) {
        throw new Error('Projects carrier creation identity changed.')
      }
      return
    }
    // Archive/restore owns its captured revision and persists this exact header in its all-carrier proof.
    // Cold setup during that finite cut must not insert a competing relation revision.
    if (this.deps.lifecycle.isCloseOnly(String(agent.id))) return
    await this.deps.store.confirmSessionCarrierHeader({
      projectId: membership.project.id,
      sessionId: membership.session.id,
      expectedRevision: binding.session.revision,
      hostSessionId: String(agent.id),
      header: agent.session.header,
    })
  }

  /** 系统原消息沿普通队列保存；只有运输事实，不生成Agent汇报或补发台账。 */
  deliverExecutionFailure(source: ProjectExecutionFailureMessageSource, message: UserMessage): Promise<ExecutionFailureDeliveryResult> {
    return this.deps.admission.acceptProjectOperation(source.projectId, async () => {
      try {
        const snapshot = await this.deps.snapshot(source.projectId)
        const main = snapshot.sessions.find(session => session.role === 'main')
        if (main === undefined) {
          return { insertion: 'not-inserted', wakeup: false, persistence: 'not-started', error: '本项目主会话已不可用；没有重建。' }
        }
        return await this.deps.admission.withTargetOperation(main.hostSessionId, async () => {
          const resolved = await this.deps.composition.ports.control.resolve(SessionId(main.hostSessionId))
          if ('error' in resolved) {
            return { insertion: 'not-inserted', wakeup: false, persistence: 'not-started', error: resolved.error.message }
          }
          this.deps.admission.assertTargetAdmitting(main.hostSessionId)
          const current = this.deps.membership.membershipsByHostSessionId.get(main.hostSessionId)
          if (this.deps.isDisposed() || current?.project.id !== source.projectId || current.session.id !== main.id || current.session.role !== 'main') {
            return { insertion: 'not-inserted', wakeup: false, persistence: 'not-started', error: '原主会话已失效；没有重建。' }
          }
          const wakeup = this.deps.lifecycle.canDrive(main.hostSessionId)
          try {
            resolved.agent.send(message, 'next-turn', wakeup)
          } catch (error) {
            return { insertion: 'unknown', wakeup: 'unknown', persistence: 'not-started', error: errorMessage(error) }
          }
          try {
            const flushed = await this.deps.ctx.sessions.flush(resolved.agent.session)
            return { insertion: 'inserted', wakeup, persistence: flushed ? 'flushed' : 'unavailable' }
          } catch (error) {
            return { insertion: 'inserted', wakeup, persistence: 'failed', error: errorMessage(error) }
          }
        })
      } catch (error) {
        return { insertion: 'not-inserted', wakeup: false, persistence: 'not-started', error: errorMessage(error) }
      }
    })
  }
}

/** Install a static, Agent-scoped role prompt and tail-placed bound identity for the exact Project and role. */
export function installProjectRolePrompt(agentCtx: Context, project: Project, session: ProjectSession): () => void {
  if (session.role !== 'main' && session.role !== 'execution') throw new Error('后台记忆不使用工作会话身份说明。')
  const disposeRole = agentCtx.systemPrompt.section({
    name: `projects:role:${session.id}`,
    order: agentCtx.systemPrompt.getSectionOrder('TEAM_POLICY'),
    text: projectRolePrompt(session.role),
  })
  const disposeBinding = agentCtx.systemPrompt.section({
    name: `projects:binding-identity:${session.id}`,
    order: agentCtx.systemPrompt.getSectionOrder('TOOLS_SDK') + 3,
    interpolate: false,
    text: projectBindingIdentityPrompt(project.id, session.id, session.role),
  })
  return () => {
    disposeBinding()
    disposeRole()
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function uniqueSourceRefs(values: readonly SourceRef[]): SourceRef[] {
  const seen = new Set<string>()
  return values.filter(value => {
    const key = nativeProjectSourceKey(value)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 当前输入与转达来源是可核对的数据，不把 Agent 转述升级成用户决定。 */
export function buildInvocationInputs(
  ctx: Context,
  composition: ProjectsRuntimeComposition,
  agent: Agent,
  snapshot: ProjectSnapshot | undefined,
  claimed: readonly ProjectInvocationInput[] = [],
): ProjectInvocationInput[] {
  const boundary = ctx.agents.turnBoundaryOf(agent.session)
  if (snapshot === undefined || boundary?.openTurnStartSeq === null || boundary?.openTurnStartSeq === undefined) return []
  const recorded = agent.session.snapshotEvents(SessionLogOffset(boundary.openTurnStartSeq + 1)).flatMap<ProjectInvocationInput>(event => {
    if (event.type !== 'user/message') return []
    const input = buildInvocationInput(composition, agent, event.data, snapshot)
    return input === undefined ? [] : [input]
  })
  return [...new Map([...recorded, ...claimed].map(input => [input.source.messageId, input])).values()]
}

export function buildInvocationInput(
  composition: ProjectsRuntimeComposition,
  agent: Agent,
  message: UserMessage,
  snapshot: ProjectSnapshot,
): ProjectInvocationInput | undefined {
  const source = message.source
  const messageRef = { kind: 'message' as const, hostSessionId: String(agent.id), messageId: String(message.id) }
  const raw = source as unknown as { kind: string; goalId?: string; revision?: number; round?: number }
  if (raw.kind === 'goal') {
    if (typeof raw.goalId !== 'string' || typeof raw.revision !== 'number' || typeof raw.round !== 'number') return undefined
    return { producer: 'goal', source: messageRef, goalId: raw.goalId, revision: raw.revision, round: raw.round, provenance: [] }
  }
  if (source.kind === 'project-execution-failure') {
    if (source.projectId !== snapshot.project.id) return undefined
    return {
      producer: source.kind, source: messageRef, run: source.run, failedAt: source.failedAt, reason: source.reason,
      inputs: source.inputs, provenance: uniqueSourceRefs(source.inputs.map(input => input.source)),
    }
  }
  if (source.kind !== 'user' && source.kind !== 'project-delivery' && source.kind !== 'project-schedule') return undefined
  if (source.kind === 'user') {
    const timing = userInputTiming(composition.ports.inputTiming.stateOf(agent.session), String(message.id))
    return { producer: 'user', source: messageRef, provenance: [], ...(timing === undefined ? {} : { timing }) }
  }
  if (source.kind === 'project-schedule') {
    const target = snapshot.sessions.find(item =>
      item.id === source.sessionId
      && carrierSessions(item).some(carrier => carrier.hostSessionId === String(agent.id))
      && (item.role === 'main' || item.role === 'execution'),
    )
    if (target === undefined || source.projectId !== snapshot.project.id) return undefined
    return {
      producer: 'project-schedule', source: messageRef, scheduleId: source.scheduleId, occurrenceId: source.occurrenceId,
      provenance: (source.trigger === 'manual' ? source.requestedBy.sources : source.managementSources ?? [])
        .flatMap<NativeProjectSource>(ref => ref.kind === 'message' || ref.kind === 'tool' || ref.kind === 'native-event' ? [ref] : []),
    }
  }
  if ('communicationFormat' in source) {
    if (source.communicationFormat !== 'projects-communication/v1') return undefined
    let saved: CommunicationSnapshotV1
    try { saved = snapshotCodec.decode(source.snapshot as unknown as JsonValue) } catch { return undefined }
    const target = snapshot.sessions.find(item => carrierSessions(item).some(carrier => carrier.hostSessionId === String(agent.id)))
    if (
      saved.projectId !== snapshot.project.id || source.projectId !== saved.projectId
      || source.deliveryId !== saved.deliveryId || source.operationRef !== saved.operationRef
      || source.senderSessionId !== saved.sender.sessionId || source.senderHostSessionId !== saved.sender.hostSessionId
      || source.targetSessionId !== saved.recipient.sessionId || source.targetHostSessionId !== saved.recipient.hostSessionId
      || saved.recipient.hostSessionId !== String(agent.id) || saved.recipient.sessionId !== target?.id
    ) return undefined
    return {
      producer: 'project-delivery', source: messageRef, deliveryId: saved.deliveryId,
      provenance: uniqueSourceRefs([...saved.userMessageParts, ...saved.contextParts].map(part => part.origin)),
    }
  }
  return { producer: 'project-delivery', source: messageRef, deliveryId: source.deliveryId, provenance: [] }
}
