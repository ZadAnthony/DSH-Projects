/** Project-owned Session lifecycle and catalog membership runtime. */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-api-workspace-files'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-cmdline'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-compaction/types'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-spill-policy'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-token-meter'
import { estimateContent } from '@deepseek-ai/dsh-token-meter/estimate'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-user-questions'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-workspace'

import type { CommunicationContentBudget } from '../communication/content-types.ts'
import { communicationError } from '../communication/contract.ts'
import type { CommunicationQuery } from '../communication/query.ts'
import type { CommunicationSavedRead } from '../communication/saved-read.ts'
import type { CommunicationAccess, CommunicationService } from '../communication/service.ts'
import type { CommunicationTranscript } from '../communication/transcript.ts'
import type { MainContinuityHistory } from '../continuity/history.ts'
import type { MainSessionManager } from '../continuity/manager.ts'
import type { MainContinuityNative } from '../continuity/native.ts'
import type { MainContinuityRuntime } from '../continuity/runtime.ts'
import type { MainAdmissionLease } from '../continuity/types.ts'
import type { ProjectsCoreAccess } from '../core/core-access.ts'
import { LifecycleStoppedPersistenceError, type ProjectExecutionLifecycle } from '../core/lifecycle-runtime.ts'
import { LifecycleBoundaryError, LifecycleOperationError } from '../core/lifecycle-types.ts'
import type { SchedulePowerFacts } from '../features/schedule/power-facts.ts'
import type { ControlledScheduleDependencies, ProjectScheduleRuntime } from '../features/schedule/runtime.ts'
import { initializeExistingProjectModelSelections } from '../features/settings/index.ts'
import { projectDetail, projectRecord, projectSessionRecord, projectSessionReplyReference } from '../harness/project-context.ts'
import { stopProjectExecution, type StopExecutionArgs } from '../harness/project-control-tools.ts'
import type { CreateSessionArgs, HistoryArgs, PreparedProjectHistoryContent, ProjectToolRuntime, ReadProjectArgs, SendMessageArgs } from '../harness/project-tools.ts'
import type { LibraryService } from '../library/library-service.ts'
import type { ProjectMemoryRuntime } from '../memory/memory-bot-runtime.ts'
import type { ProjectMemoryService } from '../memory/memory-service.ts'
import type { ProjectMemoryNotice } from '../memory/memory-types.ts'
import type {
  CreateProjectRequest, CreateProjectResult, CreateProjectSessionRequest,
  DeleteExecutionSessionRequest, DeleteProjectRequest, ExecutionLifecycleActionRequest, ExecutionLifecycleActionResult,
  ProjectBackgroundBotStatus, ProjectCommunicationFile, ProjectCommunicationNavigation, ProjectCommunicationRead, ProjectDeletionActionResult,
  ProjectDetail, ProjectInvocationInput, ProjectLifecycleActionRequest, ProjectLifecycleActionResult,
  ProjectMemorySourceContentPage, ProjectNativeSourceRead, ProjectNavigationTarget, ProjectSummary,
  QueryProjectHistoryRequest, ReadMemorySourceContentRequest, ReadProjectCommunicationRequest, ReadProjectHistoryRequest,
  ReadProjectSourceRequest, RenameExecutionSessionRequest, RenameExecutionSessionResult,
  ResolveProjectCommunicationFileRequest, ResolveProjectCommunicationNavigationRequest, UpdateProjectRequest,
} from '../public-types.ts'
import type { ProjectSourceDeletion, ProjectTargetDeletionCut } from '../records/deletion-all.ts'
import type { ProjectStore } from '../records/records.ts'
import type { MainCarrierPreparation, Project, ProjectMembership, ProjectSession, ProjectSnapshot, SourceRef } from '../records/records-types.ts'
import { durableMutationDetails } from '../shared/metadata-files.ts'
import type {} from '../shared/workspace-introduction.ts'
import { finalizeProjectHistoryContentPage, type ProjectHistoryContentRequest, type ProjectHistoryReader, type ProjectHistoryReadResult, type ProjectHistorySearchResult } from '../sources/project-history.ts'
import { readRetainedProjectSource, type NativeProjectSource, type NativeProjectSourceRead } from '../sources/source-reader.ts'
import type { PreparedToolRead } from '../sources/tool-read-pages.ts'
import type { ProjectsRuntimeComposition } from '../stock/project-ports.ts'
import { buildInvocationInputs, uniqueSourceRefs, type AgentScopeInstaller } from './agent-scope-installer.ts'
import type { BackgroundBotManager } from './background-bots.ts'
import type { MembershipIndex } from './membership-index.ts'
import { ProjectDeletionCreationSettledError, ProjectsClosingError, type OperationAdmission } from './operation-admission.ts'
import type { ProjectFeatureModules } from './project-features.ts'
import { wireRuntimeSubsystems } from './subsystem-wiring.ts'

interface ProjectToolContext {
  readonly agent: Agent
  readonly membership: ProjectMembership & { readonly session: ProjectSession & { readonly role: 'main' | 'execution' } }
  readonly snapshot: ProjectSnapshot
  readonly sources: readonly SourceRef[]
  readonly inputs: readonly ProjectInvocationInput[]
}

export interface ProjectsRuntimeOptions {
  /** Actual private graph capabilities and one shared metadata owner. */
  readonly composition?: ProjectsRuntimeComposition
  /** Published creation uses the verified façade implementation under this admission owner. */
  readonly creation?: {
    create(request: CreateProjectRequest, signal?: AbortSignal): Promise<CreateProjectResult>
    createSession(request: CreateProjectSessionRequest, signal?: AbortSignal): Promise<ProjectDetail>
    createExecution(project: Project, title: string, instructions?: string, signal?: AbortSignal): Promise<{ session: ProjectSession; warning?: string }>
  }
  /** 明确指定的后台route；缺失不能从工作默认模型猜测经济档。 */
  readonly memoryModel?: AgentOptions
  readonly sessionManagerModel?: AgentOptions
  readonly sessionManagerTimeoutMs?: number
  readonly sessionManagerDebounceMs?: number
  readonly sessionManagerSkipFirstTurnWhenSingleCarrier?: boolean
  /** Projects-owned recording policy; native deliberately has no hidden defaults. */
  readonly originalRecording?: { readonly streamCheckpointBytes: number; readonly streamCheckpointIntervalMs: number }
  /** Private controlled Host fixture only, absent from Config and Remote. */
  readonly schedule?: ControlledScheduleDependencies
  /** Actual Host factory only; the first business read waits for launcher appReady. */
  readonly automaticPower?: (hint: () => void) => SchedulePowerFacts
}

/** Aggregates the private Project domain over its single metadata and lifecycle owners. */
export class ProjectsRuntime implements ProjectToolRuntime {
  private readonly deletion: ProjectSourceDeletion
  private readonly lifecycle: ProjectExecutionLifecycle
  private readonly store: ProjectStore
  private readonly membershipIndex: MembershipIndex
  private readonly admission: OperationAdmission
  private readonly scopeInstaller: AgentScopeInstaller
  private readonly backgroundBots: BackgroundBotManager
  readonly core: ProjectsCoreAccess
  readonly library: LibraryService
  readonly memory: ProjectMemoryService
  readonly memoryRuntime: ProjectMemoryRuntime
  readonly scheduleRuntime: ProjectScheduleRuntime
  readonly continuity: MainContinuityRuntime
  readonly continuityHistory: MainContinuityHistory
  private readonly sessionManager: MainSessionManager
  private readonly continuityNative: MainContinuityNative
  readonly features: ProjectFeatureModules
  readonly communicationTranscript: CommunicationTranscript
  readonly communicationQuery: CommunicationQuery
  private readonly communicationSavedRead: CommunicationSavedRead
  private readonly communication: CommunicationService
  private readonly communicationAccess: (exec: ToolRunContext) => Promise<CommunicationAccess>
  private readonly historyReader: ProjectHistoryReader
  private readonly lifecycleDetailListeners = new Set<(snapshot: ProjectSnapshot) => void>()
  private readonly handles = new Map<string, AgentHandle>()

  private unsubscribeStore: (() => void) | undefined
  private disposeCatalogMembership: (() => void) | undefined
  private disposeProjectAgentCreated: (() => unknown) | undefined
  private disposeProjectSessionCreated: (() => unknown) | undefined
  private disposeProjectAgentDisposed: (() => unknown) | undefined
  private disposeContinuityListeners: (() => void) | undefined
  private initializing: Promise<void> | undefined
  private disposed = false
  private disposing: Promise<void> | undefined
  private admissionClose: { continuity: Promise<void>; memory: Promise<void>; schedule: Promise<void> } | undefined
  private cancelAutomaticReady: (() => void) | undefined
  private automaticConnection: Promise<void> | undefined

  /** @param ctx - Independent Projects graph. @param dataRoot - New-format journal home. */
  private readonly dataRoot: string
  private readonly composition: ProjectsRuntimeComposition

  // Preserved private accessors for existing white-box runtime tests.
  private get sourceDisposition() { return this.membershipIndex.sourceDisposition }
  private get snapshotsByProjectId() { return this.membershipIndex.snapshotsByProjectId }
  private get catalogListeners() { return this.membershipIndex.catalogListeners }
  private get projectDeletionCuts() { return this.admission.projectDeletionCuts }
  private get targetOperations() { return this.admission.targetOperations }

  constructor(private readonly ctx: Context, dataRoot: string, private readonly options: ProjectsRuntimeOptions = {}) {
    if (options.composition === undefined || options.creation === undefined) {
      throw new Error('ProjectsRuntime requires its private graph composition and creation owner')
    }
    this.composition = options.composition
    if (this.composition.paths.dataRoot !== dataRoot) throw new Error('ProjectsRuntime data root does not match its journal owner')
    this.dataRoot = dataRoot = this.composition.paths.recordsRoot
    this.disposeProjectAgentDisposed = ctx.on('agent/disposed', ({ agent }) => {
      const id = String(agent.id), handle = this.handles.get(id)
      if (handle?.agent !== agent) return
      // disposed早于最终持久关闭；仅完整成功才能归还自己的handle责任。
      void handle.dispose().then(() => {
        if (this.handles.get(id) === handle) this.handles.delete(id)
      }, (_error: unknown) => { /* 保留真实失败handle，后续删除/退出仍需核实它。 */ })
    })
    this.store = this.composition.store
    const wired = wireRuntimeSubsystems({
      ctx, dataRoot, store: this.store, composition: this.composition, handles: this.handles,
      lifecycleDetailListeners: this.lifecycleDetailListeners, toolRuntime: this,
      originalRecording: options.originalRecording, memoryModel: options.memoryModel,
      sessionManagerModel: options.sessionManagerModel, sessionManagerTimeoutMs: options.sessionManagerTimeoutMs,
      sessionManagerDebounceMs: options.sessionManagerDebounceMs,
      sessionManagerSkipFirstTurnWhenSingleCarrier: options.sessionManagerSkipFirstTurnWhenSingleCarrier,
      isDisposed: () => this.disposed, hasCatalogSubscription: () => this.disposeCatalogMembership !== undefined,
      assertReady: () => this.assertReady(), assertInitializing: () => this.assertInitializing(),
      requireProject: projectId => this.requireProject(projectId), requireDetail: projectId => this.requireDetail(projectId),
      snapshot: projectId => this.snapshot(projectId),
      historyForProject: (projectId, args, signal) => this.historyForProject(projectId, args, signal),
      prepareHistoryReadFor: (exec, args, authorize) => this.prepareHistoryReadFor(exec, args, authorize),
      prepareHistoryContent: (projectId, exec, args) => this.prepareHistoryContent(projectId, exec, args),
      authorizeNewCommunication: async (exec, access) => {
        const current = await this.toolContext(exec, 'project_send_message')
        if (current.membership.project.id !== access.projectId || current.membership.session.id !== access.sender.sessionId
          || !this.lifecycle.canDrive(access.sender.hostSessionId)) {
          throw communicationError('COMMUNICATION_NEW_OPERATION_FORBIDDEN', 'The actual sender is not admitting new communication')
        }
        this.admission.assertTargetAdmitting(access.sender.hostSessionId)
      },
      invocationInputs: (agent, snapshot, claimed) => this.invocationInputs(agent, snapshot, claimed),
      prepareExecutionDeletionTarget: (projectId, sessionId, hostSessionId, preparation) =>
        this.prepareExecutionDeletionTarget(projectId, sessionId, hostSessionId, preparation),
    })
    this.membershipIndex = wired.membershipIndex
    this.admission = wired.admission
    this.core = wired.core
    this.lifecycle = wired.lifecycle
    this.library = wired.library
    this.memory = wired.memory
    this.backgroundBots = wired.backgroundBots
    this.memoryRuntime = wired.memoryRuntime
    this.scheduleRuntime = wired.scheduleRuntime
    this.features = wired.features
    this.historyReader = wired.historyReader
    this.continuityHistory = wired.continuityHistory
    this.sessionManager = wired.sessionManager
    this.continuityNative = wired.continuityNative
    this.continuity = wired.continuity
    this.disposeContinuityListeners = wired.disposeContinuityListeners
    this.communicationTranscript = wired.communicationTranscript
    this.communicationQuery = wired.communicationQuery
    this.communicationSavedRead = wired.communicationSavedRead
    this.communication = wired.communication
    this.communicationAccess = wired.communicationAccess
    this.scopeInstaller = wired.scopeInstaller
    this.deletion = wired.deletion
  }

  /** Factory setup receives only the exact Agent created inside this graph. */
  installAgent(agent: Agent): Promise<void> { return this.scopeInstaller.installAgent(agent) }
  isCreatingCarrier(id: string): boolean { return this.admission.isCreatingCarrier(id) }
  carrierRoot(id: string): string | undefined { return this.membershipIndex.carrierRoot(id) }
  /** P0 creation remains tracked by the same lifecycle owner as all domain creation. */
  withCarrierCreation<T>(id: string, run: () => Promise<T>): Promise<T> { return this.admission.withCarrierCreation(id, run) }
  retainCarrierHandle(handle: AgentHandle): void { this.handles.set(String(handle.agent.id), handle) }

  /** Load memberships and initialize eligible retained model choices before publishing the catalog source. */
  async initialize(): Promise<void> {
    if (this.initializing !== undefined) return await this.initializing
    this.initializing = this.initializeInner()
    return await this.initializing
  }

  /** Cut producers synchronously; their real settlement is joined by dispose after model drain. */
  beginClose(): void {
    if (this.admissionClose !== undefined) return
    this.store.cancelPendingWrites(new ProjectsClosingError())
    this.disposed = true
    this.cancelAutomaticReady?.(); this.cancelAutomaticReady = undefined
    this.lifecycle.closeAdmission()
    const start = (run: () => Promise<void>): Promise<void> => {
      let promise: Promise<void>
      try { promise = run() } catch (error) { promise = Promise.reject(error) }
      void promise.catch(() => {})
      return promise
    }
    this.admissionClose = {
      continuity: start(() => this.continuity.close()),
      memory: start(() => this.memoryRuntime.close()),
      schedule: start(() => this.scheduleRuntime.closeAdmission()),
    }
    // Cancel does not dispose a handle or close its journal writer.
    for (const agent of this.ctx.agents.list()) agent.cancel({ kind: 'disposed' }, { keepInbox: true })
  }

  /** Release only live Project handles and catalog registration; durable records stay intact. */
  dispose(): Promise<void> { return this.disposing ??= this.disposeInner() }

  private async disposeInner(): Promise<void> {
    this.beginClose()
    const pending: Promise<unknown>[] = []
    const start = (run: () => unknown): Promise<unknown> => {
      let promise: Promise<unknown>
      try { promise = Promise.resolve(run()) } catch (error) { promise = Promise.reject(error) }
      pending.push(promise)
      return promise
    }
    // 所有责任先发停止；必要source通知失败也不能跳过其余真实owner。
    const continuityClosed = start(() => this.admissionClose!.continuity)
    const memoryClosed = start(() => this.admissionClose!.memory)
    const backgroundSettled = Promise.allSettled([continuityClosed, memoryClosed]).then(() => undefined)
    start(() => this.lifecycle.closeAdmission())
    start(() => this.admissionClose!.schedule)
    if (this.automaticConnection !== undefined) pending.push(this.automaticConnection)
    const ids = this.membershipIndex.collectDisposalHostIds(this.handles.keys(), this.admission.creatingRoots.keys())
    const roots = ids.map(id => ({ id: SessionId(id), epoch: this.handles.get(id)?.agent ?? this.ctx.agents.get(SessionId(id)) }))
    // Native subtree admission/rollback must be captured before root cancellation.
    start(() => this.composition.ports.control.closeOwned(roots, backgroundSettled))
    for (const { epoch } of roots) if (epoch !== undefined) start(() => epoch.cancel({ kind: 'disposed' }, { keepInbox: true }))
    // API自己持有已接纳创建/rollback和真handle；不能以registry缺席替代结局。
    for (const id of ids) {
      const creation = this.admission.creatingRoots.get(id), handle = this.handles.get(id)
      // 先停止真工作；只有仍未交回真handle的本root延后API退役，不拖住其它root。
      if (creation !== undefined && handle === undefined) this.ctx.agents.get(SessionId(id))?.cancel({ kind: 'disposed' }, { keepInbox: true })
      start(async () => {
        await backgroundSettled
        const created = creation !== undefined && handle === undefined ? await Promise.allSettled([creation]) : []
        const retirement = await this.composition.ports.control.retire(SessionId(id), { handle: this.handles.get(id) })
        const failures = created.flatMap(row => row.status === 'rejected'
          && !(row.reason instanceof ProjectsClosingError) && !(row.reason instanceof ProjectDeletionCreationSettledError) ? [row.reason] : [])
        if (retirement.status !== 'stopped') failures.push(...retirement.errors)
        if (failures.length) throw new AggregateError(failures, `项目根会话 ${id} 真实关闭未确认。`)
      })
    }
    start(() => this.lifecycle.settleAccepted())
    for (const operation of [...this.admission.targetOperations.values()].flatMap(values => [...values])) {
      pending.push(operation.catch(error => { if (!(error instanceof ProjectsClosingError)) throw error }))
    }
    if (this.initializing !== undefined) pending.push(this.initializing.catch(error => { if (!(error instanceof ProjectsClosingError)) throw error }))
    const results = await Promise.allSettled(pending)
    // 已接纳创建可以晚交回handle；此时其最后命名/保存/rollback已结算。
    const released = await Promise.allSettled([...this.handles.values()].map(handle => handle.dispose()))
    const failures = [...results, ...released].flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) {
      this.scheduleRuntime.disposeFacts()
      throw new AggregateError(failures, 'projects: Agent/B settlement teardown failed; source remains readonly')
    }
    this.handles.clear()
    this.unsubscribeStore?.(); this.unsubscribeStore = undefined
    await Promise.resolve(this.disposeProjectAgentDisposed?.()); this.disposeProjectAgentDisposed = undefined
    const disposeCreated = this.disposeProjectAgentCreated; this.disposeProjectAgentCreated = undefined
    await Promise.resolve(disposeCreated?.())
    await Promise.resolve(this.disposeProjectSessionCreated?.()); this.disposeProjectSessionCreated = undefined
    this.disposeContinuityListeners?.(); this.disposeContinuityListeners = undefined
    this.disposeCatalogMembership?.(); this.disposeCatalogMembership = undefined
    this.scheduleRuntime.disposeFacts()
    this.backgroundBots.clearNoticeListeners()
  }

  /** List durable Project records without waking any DSH Session. */
  async list(): Promise<readonly ProjectSummary[]> {
    this.assertReady()
    return (await this.store.listProjects()).map(projectRecord)
  }

  /** Read one Project record and its bindings without waking any DSH Session. */
  async get(projectId: string): Promise<ProjectDetail | undefined> {
    this.assertReady()
    return this.detail(projectId)
  }

  /** Stream committed records and confirmed lifecycle release details without waking a Session. */
  async *watch(projectId: string, signal: AbortSignal): AsyncIterable<ProjectDetail> {
    this.assertReady(); signal.throwIfAborted()
    let pending: ProjectDetail | undefined, wake: (() => void) | undefined
    const enqueue = (snapshot: ProjectSnapshot): void => {
      if (snapshot.project.id !== projectId) return
      pending = this.projectDetail(snapshot); wake?.()
    }
    const unsubscribe = this.store.subscribe(enqueue)
    this.lifecycleDetailListeners.add(enqueue)
    const abort = (): void => { wake?.() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      const initial = this.projectDetail(await this.snapshot(projectId))
      // A commit may race between the asynchronous read settling and this generator resuming.
      let lastFingerprint = detailFingerprint(initial)
      yield initial
      while (!signal.aborted) {
        const next = pending; pending = undefined
        if (next !== undefined) {
          const fingerprint = detailFingerprint(next)
          if (fingerprint === lastFingerprint) continue
          lastFingerprint = fingerprint; yield next; continue
        }
        await new Promise<void>(resolve => { wake = resolve }); wake = undefined
      }
    } finally {
      unsubscribe(); this.lifecycleDetailListeners.delete(enqueue); signal.removeEventListener('abort', abort)
    }
  }

  /** Create and save a Project and its main Session, then wait for user input. */
  create(request: CreateProjectRequest, signal?: AbortSignal): Promise<CreateProjectResult> {
    return this.acceptOperation(() => this.options.creation!.create(request, signal))
  }

  /** Persist and create one empty execution Session under an existing Project. */
  createSession(request: CreateProjectSessionRequest, signal?: AbortSignal): Promise<ProjectDetail> {
    return this.acceptProjectOperation(request.projectId, () => this.options.creation!.createSession(request, signal))
  }

  /** 改名只保存已有身份的用户标题，不投递消息或改变生命周期。 */
  renameExecutionSession(request: RenameExecutionSessionRequest): Promise<RenameExecutionSessionResult> {
    this.assertReady()
    return this.acceptProjectOperation(request.projectId, () => {
      const target = this.membershipIndex.snapshotsByProjectId.get(request.projectId)?.sessions.find(session => session.id === request.sessionId)
      if (target === undefined || target.role !== 'execution' || target.sourceLifecycle.kind !== 'available') {
        throw new Error('改名目标不是本项目的可用执行会话。')
      }
      // 首次 await 前按既有 host 身份登记；单目标/整项目删除及归档沿原 owner 排空。
      return this.admission.withTargetOperation(target.hostSessionId, () => this.renameExecutionSessionAccepted(request, target))
    }).catch((error: unknown) => {
      // 写失败仍拒绝原 accepted operation，不能让同时开始的删除把未确认保存当成功排空。
      if (error instanceof ExecutionSessionRenameError || error instanceof ExecutionSessionRenameClosingError) return error.result
      if (error instanceof ProjectsClosingError) return this.renameResult(request, 'failed', '项目服务正在退出，本次名称未保存。')
      throw error
    })
  }

  private async renameExecutionSessionAccepted(request: RenameExecutionSessionRequest, target: ProjectSession): Promise<RenameExecutionSessionResult> {
    if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1) throw new Error('执行会话修订号无效。')
    const snapshot = await this.store.getSnapshot(request.projectId)
    const current = snapshot.sessions.find(session => session.id === request.sessionId)
    if (current?.hostSessionId !== target.hostSessionId || current.role !== 'execution' || current.sourceLifecycle.kind !== 'available') {
      throw new Error('执行会话归属或来源状态已变化。')
    }
    if (current.revision !== request.expectedRevision) return this.renameResult(request, 'conflict', '执行会话已变化，已刷新当前名称；请核对后重新修改。')
    this.assertInitializing(); this.admission.assertTargetAdmitting(target.hostSessionId)
    let nativeTitle: RenameExecutionSessionResult['nativeTitle']
    try {
      // 先取得同一metadata writer再进入Store CAS；归档标题保存不需要工作准入或Agent冷恢复。
      const transaction = await this.composition.ports.control.editSessionMetadata(
        { projectId: request.projectId, sessionId: request.sessionId, hostSessionId: target.hostSessionId },
        async (session, flush) => {
          try {
            this.assertInitializing(); this.admission.assertTargetAdmitting(target.hostSessionId)
            const saved = await this.store.renameExecutionSession({
              projectId: request.projectId, sessionId: request.sessionId, hostSessionId: target.hostSessionId, expectedRevision: request.expectedRevision,
            }, async () => {
              this.assertInitializing(); this.admission.assertTargetAdmitting(target.hostSessionId)
              const accepted = this.ctx.sessionTitle.rename(session, request.title)
              nativeTitle = { title: accepted.title, saved: false }
              await flush()
              nativeTitle = { title: accepted.title, saved: true }
              this.assertInitializing(); this.admission.assertTargetAdmitting(target.hostSessionId)
              return accepted.title
            })
            return { kind: 'saved' as const, saved }
          } catch (error) { return { kind: 'failed' as const, error } }
        },
      )
      if (transaction.kind === 'failed') throw transaction.error
      const saved = transaction.saved
      return this.renameResult(request, saved.kind === 'conflict' ? 'conflict' : 'renamed',
        saved.kind === 'conflict' ? '执行会话已变化，已刷新当前名称；请核对后重新修改。' : '执行会话名称已保存。', nativeTitle)
    } catch (error: unknown) {
      if (error instanceof ProjectsClosingError && nativeTitle === undefined) throw error
      const message = nativeTitle === undefined ? `执行会话改名未完成：${errorMessage(error)}`
        : error instanceof ProjectsClosingError && nativeTitle.saved ? `项目服务正在退出，改名未完整保存：聊天标题已保存为「${nativeTitle.title}」，项目列表名称未更新。`
        : nativeTitle.saved ? `改名未完整保存：聊天标题已保存为「${nativeTitle.title}」，项目列表名称保存未确认。${errorMessage(error)}`
        : `改名未完整保存：聊天已接纳「${nativeTitle.title}」，但其落盘未确认；项目列表名称未更新。${errorMessage(error)}`
      const result = await this.renameResult(request, 'failed', message, nativeTitle)
      if (error instanceof ProjectsClosingError) throw new ExecutionSessionRenameClosingError(result)
      throw new ExecutionSessionRenameError(result, { cause: error })
    }
  }

  private async renameResult(
    request: RenameExecutionSessionRequest, kind: RenameExecutionSessionResult['kind'], message: string, nativeTitle?: RenameExecutionSessionResult['nativeTitle'],
  ): Promise<RenameExecutionSessionResult> {
    return { kind, sessionId: request.sessionId, detail: await this.requireDetail(request.projectId), message, ...(nativeTitle === undefined ? {} : { nativeTitle }) }
  }

  async executionLifecycle(request: ExecutionLifecycleActionRequest): Promise<ExecutionLifecycleActionResult> {
    this.assertReady()
    let result: ExecutionLifecycleActionResult['kind'] = 'failed', message: string, stoppedConfirmed = false
    try {
      const changed = await this.lifecycle.change(request, request.action)
      result = changed.kind; stoppedConfirmed = changed.kind !== 'unchanged'
      message = changed.kind === 'archived' ? '执行会话已归档，当前运行已结束；后来消息已保留。'
        : changed.kind === 'restored' ? '执行会话已恢复；本次没有发送消息或自动续跑。'
        : '归档记录未变化；本次没有重新确认停止或执行工作。'
    } catch (error: unknown) {
      stoppedConfirmed = error instanceof LifecycleOperationError && (error.stoppedConfirmed || error.cause instanceof LifecycleStoppedPersistenceError)
      const boundary = error instanceof LifecycleBoundaryError ? error.code : undefined
      const reason = boundary === 'LIFECYCLE_PROJECT_ACTION_REQUIRED' ? '主会话的同类操作属于整个项目，请使用项目入口。'
        : boundary === 'LIFECYCLE_SCHEDULES_OUT_OF_SLICE' ? '该会话有定时设置，当前入口尚未接入此类会话。'
        : boundary === 'LIFECYCLE_PROJECT_ARCHIVED' ? '请先恢复整个项目。'
        : error instanceof LifecycleOperationError && error.stage === 'prepare-archive' ? '归档准备或记录保存失败。'
        : error instanceof LifecycleOperationError && error.stage === 'save-restore' ? '恢复记录保存失败。'
        : '本次处理失败，未自动回滚或重试。'
      message = error instanceof LifecycleOperationError && error.cause instanceof Error
        ? error.cause.message : `本次${request.action === 'archive' ? '归档' : '恢复'}未完成。${reason}`
      this.ctx.logger.warn(`projects: execution lifecycle ${request.projectId}/${request.sessionId}: ${errorMessage(error)}`)
    }
    const actual = await this.store.getSnapshot(request.projectId)
    if (result !== 'failed') this.membershipIndex.replaceProjectMembership(actual)
    const detail = this.projectDetail(actual), session = detail.sessions.find(item => item.id === request.sessionId)
    if (session === undefined) throw new Error('生命周期目标当前不可读。')
    if (result === 'failed') message += ` 当前记录：${session.archived ? '已归档' : '活跃'}；${stoppedConfirmed ? '当前运行已结束' : '当前停止结果未确认'}。`
    return { kind: result, detail, stoppedConfirmed, admissionHeld: !this.lifecycle.canDrive(session.hostSessionId), message }
  }

  async deleteExecutionSession(request: DeleteExecutionSessionRequest): Promise<ProjectDeletionActionResult> { this.assertReady(); return this.deletion.deleteExecution(request) }
  async deleteProject(request: DeleteProjectRequest): Promise<ProjectDeletionActionResult> { this.assertReady(); return this.deletion.deleteProject(request) }

  async projectLifecycle(request: ProjectLifecycleActionRequest): Promise<ProjectLifecycleActionResult> {
    this.assertReady()
    const { snapshot, ...result } = await this.lifecycle.changeProject(request)
    return { ...result, detail: this.projectDetail(snapshot) }
  }

  /** Update the P1.0 Project fields and return the actual saved detail. */
  update(request: UpdateProjectRequest): Promise<ProjectDetail> {
    return this.acceptProjectOperation(request.projectId, () => this.updateAccepted(request))
  }

  private async updateAccepted(request: UpdateProjectRequest): Promise<ProjectDetail> {
    this.assertReady()
    if (request.expectedRevision === undefined) {
      throw new RemoteError('projects/update-revision-required', '请刷新项目后按所读取的版本保存；缺少编辑版本，未提交本次修改。', { projectId: request.projectId })
    }
    const current = await this.requireProject(request.projectId)
    let result
    try {
      result = await this.store.updateProject(current.id, {
        ...(request.name === undefined ? {} : { name: request.name }),
        ...(request.workspace === undefined ? {} : { workspace: request.workspace }),
      }, { expectedRevision: request.expectedRevision })
    } catch (error) {
      const detail = durableMutationDetails(error)
      if (detail !== undefined && detail.effect !== 'none') {
        throw new RemoteError('projects/update-unconfirmed', detail.message, { projectId: request.projectId, stage: detail.stage, effect: detail.effect }, { cause: error })
      }
      throw error
    }
    const actual = await this.requireDetail(result.project.id)
    if (result.kind === 'conflict') throw new RemoteError('projects/update-conflict', '项目已被其它窗口修改；本次未覆盖，请核对当前内容后重新保存。', { current: actual })
    return actual
  }

  /** 按需读当前基础事实、同一看板正文和精确原生来源。 */
  async readProject(exec: ToolRunContext, args: ReadProjectArgs): Promise<JsonValue> {
    if (args.operation_ref !== undefined || args.delivery_id !== undefined) {
      if ((args.operation_ref === undefined) === (args.delivery_id === undefined)
        || args.source_host_session_id !== undefined || args.source_message_id !== undefined || args.source_tool_call_id !== undefined) {
        throw communicationError('COMMUNICATION_QUERY_ARGUMENTS_INVALID', 'Use exactly one operation_ref or delivery_id without another source locator')
      }
      const access = await this.communicationAccess(exec)
      return await this.communicationQuery.read(access.projectId, { operationRef: args.operation_ref, deliveryId: args.delivery_id }) as unknown as JsonValue
    }
    const current = await this.toolContext(exec, 'project_read')
    if (current.membership.session.role !== 'main' && current.membership.session.role !== 'execution') {
      throw projectToolError('后台记忆不属于工作会话。', 'PROJECT_TOOL_SESSION_REQUIRED')
    }
    const source = nativeSourceFromReadArgs(args)
    const nativeSource = source === undefined ? undefined : await this.readSourceForProject(current.snapshot, source, exec.signal)
    const detail = this.projectDetail(current.snapshot)
    return asJson({
      ...detail,
      sessions: detail.sessions.map(session => ({ ...session, ...projectSessionReplyReference(session) })),
      overview: await this.features.overview({ kind: 'session', sessionId: current.membership.session.id, role: current.membership.session.role })
        .readContext({ projectId: current.snapshot.project.id }),
      targets: [projectTarget(current.membership.session)],
      currentSession: { id: current.membership.session.id, role: current.membership.session.role, ...projectSessionReplyReference(current.membership.session) },
      invocationInputs: current.inputs,
      ...(nativeSource === undefined ? {} : { source: nativeSource, currentMemory: await this.memoryRelations(current, nativeSource.items, exec.signal) }),
    })
  }

  /** Read a stored Project source for UI use without activating its DSH Agent. */
  async readSource(request: ReadProjectSourceRequest, signal: AbortSignal): Promise<ProjectNativeSourceRead> {
    this.assertReady(); signal.throwIfAborted()
    return await this.readSourceForProject(await this.snapshot(request.projectId), request.source, signal)
  }

  async queryHistory(request: QueryProjectHistoryRequest, signal: AbortSignal): Promise<ProjectHistorySearchResult> {
    this.assertReady()
    const { projectId, ...query } = request
    return this.historyReader.search(projectId, query, signal, undefined, { displaySummary: true, chat: true })
  }

  async readHistory(request: ReadProjectHistoryRequest, signal: AbortSignal): Promise<ProjectHistoryReadResult> {
    this.assertReady()
    const { projectId, ...query } = request
    return this.historyReader.read(projectId, query, signal, { chat: true })
  }

  async readCommunication(request: ReadProjectCommunicationRequest, signal: AbortSignal): Promise<ProjectCommunicationRead> {
    this.assertReady(); signal.throwIfAborted(); return this.communicationSavedRead.readCommunication(request, signal)
  }

  async resolveCommunicationNavigation(request: ResolveProjectCommunicationNavigationRequest, signal: AbortSignal): Promise<ProjectCommunicationNavigation> {
    this.assertReady(); signal.throwIfAborted(); return this.communicationSavedRead.resolveCommunicationNavigation(request, signal)
  }

  async resolveCommunicationFile(request: ResolveProjectCommunicationFileRequest, signal: AbortSignal): Promise<ProjectCommunicationFile> {
    this.assertReady(); signal.throwIfAborted(); return this.communicationSavedRead.resolveCommunicationFile(request, signal)
  }

  /** Browser settings uses the same retained source reader; no tool/Agent/model is created. */
  async readMemorySourceContent(request: ReadMemorySourceContentRequest, signal: AbortSignal): Promise<ProjectMemorySourceContentPage> {
    this.assertReady(); signal.throwIfAborted()
    await this.core.forSettingsUser(request.projectId)
    return this.historyReader.readContent(request.projectId, request.content, { estimate: content => estimateContent(content) }, signal)
  }

  /** Capture the real output-retention owner once for this exact execution. */
  async readHistoryContent(exec: ToolRunContext, args: ProjectHistoryContentRequest): Promise<PreparedProjectHistoryContent> {
    const current = await this.toolContext(exec, 'project_history')
    return this.prepareHistoryContent(current.membership.project.id, exec, args)
  }

  private async prepareHistoryContent(projectId: string, exec: ToolRunContext, args: ProjectHistoryContentRequest): Promise<PreparedProjectHistoryContent> {
    const budget: CommunicationContentBudget = this.ctx.get('toolResultRetention')?.budget(exec) ?? { estimate: content => estimateContent(content) }
    const page = await this.historyReader.readContent(projectId, args, budget, exec.signal)
    return { page, finalize: retained => finalizeProjectHistoryContentPage(page, retained, budget) }
  }

  async history(exec: ToolRunContext, args: HistoryArgs): Promise<JsonValue> {
    const current = await this.toolContext(exec, 'project_history')
    return this.historyForProject(current.membership.project.id, args, exec.signal, current)
  }

  async prepareHistoryRead(exec: ToolRunContext, args: HistoryArgs): Promise<PreparedToolRead> {
    return this.prepareHistoryReadFor(exec, args, async next => {
      const current = await this.toolContext(next, 'project_history')
      return { projectId: current.membership.project.id, current }
    })
  }

  private async prepareHistoryReadFor(
    exec: ToolRunContext, args: HistoryArgs, authorize: (exec: ToolRunContext) => Promise<{ projectId: string; current?: ProjectToolContext }>,
  ): Promise<PreparedToolRead> {
    const access = await authorize(exec), projectId = access.projectId
    let samePage: ((signal?: AbortSignal) => Promise<ProjectHistorySearchResult>) | undefined
    const value = await this.historyForProject(projectId, args, exec.signal, access.current, read => { samePage = read })
    const read = samePage
    return {
      value,
      ...(read === undefined ? {} : {
        reread: async (next: ToolRunContext) => {
          const fresh = await authorize(next)
          if (fresh.projectId !== projectId) throw projectToolError('History result belongs to another Project.', 'PROJECT_HISTORY_ARGUMENTS_INVALID')
          const result = await read(next.signal)
          return asJson({ ...result, ...(fresh.current === undefined ? {} : { currentMemory: await this.memoryRelations(fresh.current, result.items, next.signal) }) })
        },
      }),
    }
  }

  private async historyForProject(
    projectId: string, args: HistoryArgs, signal: AbortSignal, current?: ProjectToolContext,
    captureSamePage?: (read: (signal?: AbortSignal) => Promise<ProjectHistorySearchResult>) => void,
  ): Promise<JsonValue> {
    const named = args.source_host_session_id !== undefined || args.source_message_id !== undefined || args.source_tool_call_id !== undefined
    if (args.source !== undefined && named) throw projectToolError('source 不可与命名原生定位混用。', 'PROJECT_HISTORY_ARGUMENTS_INVALID')
    const source = args.source ?? nativeSourceFromReadArgs(args)
    if (args.action === 'read') {
      if (source === undefined || args.session_ids !== undefined || args.from_time !== undefined || args.to_time !== undefined
        || args.host_session_ids !== undefined || args.producer !== undefined || args.record_kinds !== undefined || args.time_field !== undefined
        || args.keyword !== undefined || args.speaker !== undefined || args.cursor !== undefined || args.limit !== undefined) {
        throw projectToolError('read 只接受精确消息/tool定位及前后文数量。', 'PROJECT_HISTORY_ARGUMENTS_INVALID')
      }
      const result = await this.historyReader.read(projectId, { source, before: args.before, after: args.after }, signal)
      return asJson({ ...result, ...(current === undefined ? {} : { currentMemory: await this.memoryRelations(current, result.items, signal) }) })
    }
    if (args.action !== 'search' || source !== undefined || args.before !== undefined || args.after !== undefined) {
      throw projectToolError('search 使用筛选条件，read 使用精确来源定位。', 'PROJECT_HISTORY_ARGUMENTS_INVALID')
    }
    const result = await this.historyReader.search(projectId, {
      sessionIds: args.session_ids, hostSessionIds: args.host_session_ids, producer: args.producer, recordKinds: args.record_kinds,
      timeField: args.time_field, fromTime: historyTime(args.from_time), toTime: historyTime(args.to_time),
      speaker: args.speaker, keyword: args.keyword, limit: args.limit, cursor: args.cursor,
    }, signal, captureSamePage)
    return asJson({ ...result, ...(current === undefined ? {} : { currentMemory: await this.memoryRelations(current, result.items, signal) }) })
  }

  /** 只在工作工具组合层附关系；UI及原生reader继续忠实提供原件。 */
  private memoryRelations(current: ProjectToolContext, items: readonly { nativeSource?: NativeProjectSource }[], signal: AbortSignal) {
    const sources = items.flatMap(item => item.nativeSource !== undefined && (item.nativeSource.kind === 'message' || item.nativeSource.kind === 'native-event') ? [item.nativeSource] : [])
    return this.memory.relateMessageSources({
      projectId: current.membership.project.id, actor: { kind: 'session', hostSessionId: current.membership.session.hostSessionId }, signal,
    }, sources)
  }

  /** 主会话新建或复用执行会话后直接发送交办，不生成业务任务对象。 */
  async createProjectSession(exec: ToolRunContext, args: CreateSessionArgs): Promise<JsonValue> {
    const current = await this.toolContext(exec, 'project_create_session')
    this.requireRole(current, 'main', 'project_create_session')
    const title = requiredText(args.title, 'title')
    if (args.instructions !== undefined && typeof args.instructions !== 'string') {
      throw communicationError('COMMUNICATION_ARGUMENTS_INVALID', 'instructions must be a complete string, including an explicit empty value')
    }
    const created = await this.acceptProjectOperation(current.snapshot.project.id, () =>
      this.options.creation!.createExecution(current.snapshot.project, title, args.instructions, exec.signal))
    return asJson({
      projectId: current.snapshot.project.id, creation: 'created',
      target: { ...projectSessionRecord(created.session), ...projectSessionReplyReference(created.session) },
      targets: [projectTarget(created.session)], modelStarted: false,
      ...(created.warning === undefined ? {} : { error: created.warning }),
    })
  }

  sendProjectMessage(exec: ToolRunContext, args: SendMessageArgs): Promise<JsonValue> { return this.communication.send(exec, args) }

  async stopExecution(exec: ToolRunContext, args: StopExecutionArgs): Promise<JsonValue> {
    return asJson(await stopProjectExecution(exec, args, {
      ctx: this.ctx,
      resolveCall: async call => {
        const current = await this.toolContext(call, 'project_stop_execution')
        return { projectId: current.membership.project.id, sessionId: current.membership.session.id, hostSessionId: String(current.agent.id), role: current.membership.session.role }
      },
      readUserSource: async (projectId, source, signal) => {
        const original = await this.core.requireOriginalUser(projectId, source, signal)
        return { readable: true, isUserDecision: true, text: original.quote }
      },
      readTarget: async (projectId, sessionId) => {
        const target = await this.store.findDispatchTarget(projectId, sessionId)
        return target === undefined || (target.role !== 'main' && target.role !== 'execution')
          ? undefined : { projectId, sessionId: target.id, hostSessionId: target.hostSessionId, role: target.role }
      },
      assertCurrent: (call, target) => {
        const agent = exec.agent, caller = this.membershipIndex.membershipsByHostSessionId.get(call.hostSessionId)
        const current = this.membershipIndex.membershipsByHostSessionId.get(target.hostSessionId)
        if (this.disposed || agent === undefined || String(agent.id) !== call.hostSessionId
          || this.ctx.agents.get(agent.id) !== agent || agent.status !== 'running' || this.ctx.agents.currentInitiator() !== agent
          || caller?.project.id !== call.projectId || caller.session.id !== call.sessionId || caller.session.role !== 'main'
          || !this.lifecycle.canDrive(call.hostSessionId)
          || current?.project.id !== call.projectId || current.session.id !== target.sessionId || current.session.role !== 'execution') {
          throw new Error('停止调用的真实主会话、执行目标或生命周期已变化。')
        }
        this.admission.assertTargetAdmitting(call.hostSessionId); this.admission.assertTargetAdmitting(target.hostSessionId)
      },
    }))
  }

  /** Recover caller identity, Project membership, and only sources consumed in this active turn. */
  private async toolContext(exec: ToolRunContext, toolName: string): Promise<ProjectToolContext> {
    const agent = exec.agent
    if (agent === undefined || this.ctx.agents.get(agent.id) !== agent || agent.status !== 'running' || this.ctx.agents.currentInitiator() !== agent) {
      throw projectToolError(`${toolName} requires the exact live Project Agent in its active turn`, 'PROJECT_TOOL_DRIVER_REQUIRED')
    }
    const membership = this.membershipIndex.membershipsByHostSessionId.get(agent.id)
    if (membership === undefined || (membership.session.role !== 'main' && membership.session.role !== 'execution')) {
      throw projectToolError(`${toolName} is available only in a Project session`, 'PROJECT_TOOL_SESSION_REQUIRED')
    }
    const boundary = this.ctx.agents.turnBoundaryOf(agent.session)
    if (boundary === undefined || boundary.openTurnStartSeq === null) {
      throw projectToolError(`${toolName} requires an open Project turn`, 'PROJECT_TOOL_TURN_REQUIRED')
    }
    const snapshot = await this.snapshot(membership.project.id)
    const sources: SourceRef[] = [], inputs = this.invocationInputs(agent, snapshot)
    for (const input of inputs) sources.push(input.source, ...input.provenance)
    const scope = await this.core.forTool(exec, toolName)
    sources.push(...scope.invocationSources.filter(source => source.kind === 'native-event' && source.toolCallId === String(exec.callId)))
    return { agent, membership: { ...membership, session: { ...membership.session, role: membership.session.role } }, snapshot, sources: uniqueSourceRefs(sources), inputs }
  }

  private invocationInputs(agent: Agent, snapshot: ProjectSnapshot | undefined, claimed: readonly ProjectInvocationInput[] = []): ProjectInvocationInput[] {
    return buildInvocationInputs(this.ctx, this.composition, agent, snapshot, claimed)
  }

  /** 核对同项目归属后读取原始日志；定位不必已登记在项目记录里。 */
  private async readSourceForProject(snapshot: ProjectSnapshot, source: NativeProjectSource, signal?: AbortSignal): Promise<ProjectNativeSourceRead> {
    return nativeSourceRead(await readRetainedProjectSource(this.ctx, snapshot.project.id, source,
      id => this.core.readSessionSource(id, snapshot.project.id), { signal, assertAdmitting: id => this.admission.assertTargetAdmitting(id) }))
  }

  private requireRole(current: ProjectToolContext, role: ProjectSession['role'], toolName: string): void {
    if (current.membership.session.role === role) return
    throw projectToolError(`${toolName} is available only to the Project ${role} session`, 'PROJECT_TOOL_ROLE_REQUIRED')
  }

  private async initializeInner(): Promise<void> {
    await this.store.init(); this.assertInitializing()
    const { snapshots: retained, corrupted } = await this.store.listRetainedSnapshotsResilient(); this.assertInitializing()
    for (const item of corrupted) {
      this.ctx.logger.warn(`projects: skipping corrupt project record during startup (projectId=${item.projectId}, path=${item.path}): ${item.error}`)
    }
    // Complete the exact retained identity index before native model/recovery operations can materialize a Project Agent.
    this.membershipIndex.replaceAllProjectMemberships(retained)
    const incomingModel = this.ctx.agentDefaultModel.currentSelection()
    this.membershipIndex.modelInitializationErrors = await initializeExistingProjectModelSelections(this.ctx, retained.flatMap(snapshot =>
      snapshot.sessions.filter(session => session.sourceLifecycle.kind === 'available' && (session.role === 'main' || session.role === 'execution'))
        .map(session => SessionId(session.hostSessionId))), incomingModel)
    this.assertInitializing()
    for (const [id, error] of this.membershipIndex.modelInitializationErrors) this.ctx.logger.warn(`projects: model initialization failed for ${id}`, error)
    // Reopen follows the durable relation. Unpublished roots are only retired, never created or driven.
    for (const snapshot of retained) for (const session of snapshot.sessions) {
      let revision = session.revision
      for (const preparation of session.mainPreparations ?? []) {
        if (preparation.state === 'committed' || preparation.retirement === 'confirmed' || preparation.sourceLifecycle !== undefined) continue
        const result = await this.composition.ports.control.retire(SessionId(preparation.toHostSessionId))
        const settled = await this.store.abandonMainPreparation({
          projectId: snapshot.project.id, sessionId: session.id, attemptId: preparation.attemptId, expectedRevision: revision, retirementConfirmed: result.status === 'stopped',
        })
        if (settled.kind !== 'updated') throw new Error('Recovery preparation revision conflicted before admission.')
        revision = settled.session.revision
        this.membershipIndex.replaceProjectMembership(await this.store.getSnapshot(snapshot.project.id))
        if (result.status !== 'stopped') this.ctx.logger.warn('projects: unpublished main preparation retirement is unconfirmed', preparation.toHostSessionId)
      }
    }
    await this.lifecycle.initializeSources([...this.membershipIndex.snapshotsByProjectId.values()]); this.assertInitializing()
    this.membershipIndex.publishCatalogSnapshot()
    // 旧空live来源不抢writer；同一失败事实也必须阻止原实例继续驱动。
    for (const id of this.membershipIndex.modelInitializationErrors.keys()) {
      const live = this.ctx.agents.get(id), membership = this.membershipIndex.membershipsByHostSessionId.get(id)
      if (live !== undefined && membership !== undefined) await this.scopeInstaller.installProjectAgentScope(live, membership)
    }
    const unsubscribeSource = this.store.addSourceDispositionListener(snapshot => { this.membershipIndex.replaceProjectMembership(snapshot) })
    const unsubscribeDisplay = this.store.subscribe(snapshot => { this.features.notifyUsage(snapshot.project.id) })
    this.unsubscribeStore = () => { unsubscribeSource(); unsubscribeDisplay() }
    try {
      this.disposeCatalogMembership = this.composition.ports.control.registerSourceDisposition({
        getSnapshot: () => this.membershipIndex.sourceDisposition,
        subscribe: listener => { this.membershipIndex.catalogListeners.add(listener); return () => { this.membershipIndex.catalogListeners.delete(listener) } },
      })
    } catch (error: unknown) {
      this.disposeCatalogMembership?.(); this.disposeCatalogMembership = undefined
      this.unsubscribeStore(); this.unsubscribeStore = undefined; throw error
    }
    // Native Session Controller may lazily resume an exact Project Session on Client retain.
    this.disposeProjectSessionCreated = this.ctx.on('session/created', session => this.lifecycle.captureSession(session))
    this.disposeProjectAgentCreated = this.ctx.on('agent/created', async ({ agent }) => {
      const membership = this.membershipIndex.membershipsByHostSessionId.get(agent.id)
      if (membership !== undefined) await this.scopeInstaller.installProjectAgentScope(agent, membership)
    })
    this.assertInitializing()
    this.scheduleRuntime.markHostReady()
    if (this.options.schedule !== undefined) await this.scheduleRuntime.connectControlled(this.options.schedule)
    else if (this.options.automaticPower !== undefined) {
      this.automaticConnection = this.connectAutomaticSchedule()
      await this.automaticConnection
    }
    this.assertInitializing()
  }

  private async connectAutomaticSchedule(): Promise<void> {
    let facts: SchedulePowerFacts | undefined
    try {
      if (this.disposed) return
      facts = this.options.automaticPower!(() => {
        void this.scheduleRuntime.hint().catch(error => this.ctx.logger.warn(`projects: schedule observation failed: ${errorMessage(error)}`))
      })
      if (this.disposed) { facts.dispose(); return }
      await this.scheduleRuntime.connectHost({ powerFacts: facts })
    } catch (error) {
      facts?.dispose()
      if (!this.disposed) this.ctx.logger.warn(`projects: automatic schedule connection failed: ${errorMessage(error)}`)
    }
  }

  private assertInitializing(): void { if (this.disposed) throw new ProjectsClosingError() }

  /** Stable main targets acquire their exact host before any preparation await. */
  withCurrentMainAdmission<T>(projectId: string, sessionId: string, operation: string, run: (lease: MainAdmissionLease) => Promise<T>): Promise<T> {
    return this.admission.withCurrentMainAdmission(projectId, sessionId, operation, run)
  }
  /** Host-only accepted request boundary, shared with the original target-operation owner. */
  acceptOperation<T>(run: () => Promise<T>): Promise<T> { return this.admission.acceptOperation(run) }
  acceptProjectOperation<T>(projectId: string, run: () => Promise<T>): Promise<T> { return this.admission.acceptProjectOperation(projectId, run) }
  publishMemoryNotice(notice: ProjectMemoryNotice): void { this.backgroundBots.publishMemoryNotice(notice) }
  watchMemoryChanges(projectId: string, signal: AbortSignal): AsyncIterable<ProjectMemoryNotice> { return this.backgroundBots.watchMemoryChanges(projectId, signal) }
  readBackgroundBotStatus(projectId: string, signal?: AbortSignal): Promise<ProjectBackgroundBotStatus> {
    return this.acceptProjectOperation(projectId, () => this.backgroundBots.readBackgroundBotStatus(projectId, {
      memoryBatches: this.memoryRuntime.batches,
      continuity: this.continuity as { readonly readProjectStatus?: (projectId: string) => ProjectBackgroundBotStatus['sessionManager'] },
    }, signal))
  }
  retryBackgroundMemoryBot(projectId: string, signal?: AbortSignal): Promise<ProjectBackgroundBotStatus> {
    return this.acceptProjectOperation(projectId, () => this.backgroundBots.retryBackgroundMemoryBot(projectId, {
      memoryBatches: this.memoryRuntime.batches,
      continuity: this.continuity as { readonly readProjectStatus?: (projectId: string) => ProjectBackgroundBotStatus['sessionManager'] },
    }, signal))
  }

  private ensureMemoryBot(projectId: string): Promise<Agent> { return this.backgroundBots.ensureMemoryBot(projectId) }
  private prepareExecutionDeletionTarget(projectId: string, sessionId: string, hostSessionId: string, preparation?: MainCarrierPreparation): ProjectTargetDeletionCut {
    return this.admission.prepareExecutionDeletionTarget(projectId, sessionId, hostSessionId, preparation)
  }

  private projectDetail(snapshot: ProjectSnapshot): ProjectDetail {
    const pendingRestores = this.lifecycle.pendingRestores(snapshot.project.id)
    const modelInitializationErrors = snapshot.sessions.flatMap(session => {
      const error = this.membershipIndex.modelInitializationErrors.get(SessionId(session.hostSessionId))
      return error === undefined ? [] : [{ hostSessionId: session.hostSessionId, message: errorMessage(error) }]
    })
    return {
      ...projectDetail(snapshot), ...(pendingRestores.length ? { pendingRestores } : {}),
      ...(modelInitializationErrors.length ? { modelInitializationErrors } : {}),
    }
  }

  private async detail(projectId: string): Promise<ProjectDetail | undefined> {
    const snapshot = await this.store.findSnapshot(projectId)
    return snapshot === undefined ? undefined : this.projectDetail(snapshot)
  }

  private async requireDetail(projectId: string): Promise<ProjectDetail> {
    const detail = await this.detail(projectId)
    if (detail === undefined) throw new ProjectNotFoundError(projectId)
    return detail
  }

  private async requireProject(projectId: string): Promise<Project> {
    const project = await this.store.getProject(projectId)
    if (project === undefined) throw new ProjectNotFoundError(projectId)
    return project
  }

  /** Read or hydrate exactly one Project record; this never resolves a DSH Agent. */
  private async snapshot(projectId: string): Promise<ProjectSnapshot> {
    const cached = this.membershipIndex.snapshotsByProjectId.get(projectId)
    if (cached !== undefined) return cached
    const snapshot = await this.store.findSnapshot(projectId)
    if (snapshot === undefined) throw new ProjectNotFoundError(projectId)
    this.membershipIndex.replaceProjectMembership(snapshot)
    return snapshot
  }

  private assertReady(): void { if (this.initializing === undefined || this.disposed) throw new Error('projects: runtime is not active') }
}

/** 仅把真实失败反馈交给用户；已接纳的写操作本身仍以 rejection 结算。 */
class ExecutionSessionRenameError extends Error {
  constructor(readonly result: RenameExecutionSessionResult, options: ErrorOptions) { super(result.message, options) }
}

/** 退出取消不伪装成落盘故障；原生已保存值仍随结果返回。 */
class ExecutionSessionRenameClosingError extends ProjectsClosingError {
  constructor(readonly result: RenameExecutionSessionResult) { super() }
}

/** Local, pre-wire signal that a requested durable Project record is absent. */
export class ProjectNotFoundError extends Error {
  constructor(readonly projectId: string) { super(`Project not found: ${projectId}`) }
}

function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error) }
function projectTarget(session: Pick<ProjectSession, 'id' | 'role'>): ProjectNavigationTarget {
  if (session.role !== 'main' && session.role !== 'execution') throw new Error('后台记忆不是工作导航目标。')
  return { kind: session.role, sessionId: session.id }
}
function historyTime(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!/T.+(?:Z|[+-]\d{2}:\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) {
    throw projectToolError('历史时间需为带时区的 ISO 时间。', 'PROJECT_HISTORY_TIME_INVALID')
  }
  return Date.parse(value)
}
function requiredText(value: string, label: string): string {
  if (value.trim().length === 0) throw projectToolError(`${label} must not be empty`, 'PROJECT_TOOL_TEXT_REQUIRED')
  return value
}
function projectToolError(message: string, code: string): HarnessError { return new HarnessError(message, code) }
function asJson(value: unknown): JsonValue { return value as JsonValue }
/** 同一持久版本也可能完成恢复；完整detail相等才是重复通知。 */
function detailFingerprint(detail: ProjectDetail): string { return JSON.stringify(detail) }
function nativeSourceFromReadArgs(args: ReadProjectArgs): NativeProjectSource | undefined {
  const hostSessionId = args.source_host_session_id, messageId = args.source_message_id, toolCallId = args.source_tool_call_id
  if (hostSessionId === undefined && messageId === undefined && toolCallId === undefined) return undefined
  if (hostSessionId === undefined || (messageId === undefined && toolCallId === undefined) || (messageId !== undefined && toolCallId !== undefined)) {
    throw projectToolError('project_read source lookup requires source_host_session_id and exactly one of source_message_id or source_tool_call_id', 'PROJECT_SOURCE_ARGUMENTS_INVALID')
  }
  if (messageId !== undefined) return { kind: 'message', hostSessionId, messageId }
  if (toolCallId !== undefined) return { kind: 'tool', hostSessionId, toolCallId }
  throw projectToolError('project_read source lookup is incomplete', 'PROJECT_SOURCE_ARGUMENTS_INVALID')
}
function nativeSourceRead(value: NativeProjectSourceRead): ProjectNativeSourceRead {
  return { ...value, items: value.items.map(item => ({ ...item })) }
}
