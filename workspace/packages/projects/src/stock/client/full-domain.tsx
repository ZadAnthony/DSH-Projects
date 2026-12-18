/** Full Projects product, composed solely inside its independent native Client domain. */
import { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-gateway/client'
import { apply as applyRenderer } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { apply as applyUiSession } from '@deepseek-ai/dsh-client-ui-session/client'
import { apply as applySessionStatus } from '@deepseek-ai/dsh-client-ui-session-status/client'
import UiResponsiveService from '@deepseek-ai/dsh-client-ui-responsive/client'
import { apply as applyTools } from '@deepseek-ai/dsh-client-ui-tool/client'
import { apply as applyAttachments } from '@deepseek-ai/dsh-client-ui-attachment/client'
import { apply as applyFileDrag } from '@deepseek-ai/dsh-client-ui-file-drag/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { WorkspaceFileText, WorkspaceFileBytes } from '@deepseek-ai/dsh-api-workspace-files/types'
import type { RemoteStreamHandle, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ProjectUiConfigurationStatus } from '../ui-host/types.ts'
import type { ProjectDetail, ReadProjectCommunicationRequest } from '../../public-types.ts'
import type { NativeEventSource, NativeProjectSource } from '../../shared/source-types.ts'
import type { NativeFileOpenPort, ProjectLogicalBinding, ProjectPanelReference, ProjectsRemote } from '../../client/controller.ts'
import type { ProjectCommunicationInjected, ProjectCommunicationFileContext } from '../../client/ProjectCommunicationCard.tsx'
import { projectSourceNavigation, type ProjectConversationFilePage } from '../../client/workflow-navigation.ts'
import type { ProjectUiCarrierAddress, ProjectUiTarget, ProjectUiFileReadRequest, ProjectUiFileBytesRequest, ProjectUiChangesRequest, ProjectUiChangesDiffRequest, ProjectUiChangesSummary } from '../ui-host/types.ts'
import { ProjectSessions } from './sessions.ts'
import { ProjectRemoteShim, type FullProjectClientRemotePort, type ProjectInteractionSubmission } from './remote-shim.ts'
import { ProjectClientPreferences, type ProjectClientPreferenceBridge } from './preferences.ts'
import { installProjectNativeAccess, installProjectNativeModules } from './access.ts'
import { applyProjectConversation, type ProjectDraftRegistry } from './compat/input/index.ts'
import { sameCarrier, type CarrierAddress } from './draft/types.ts'
import { installProjectNativeCapabilities, type ProjectNativeCapabilities, type ProjectNativeToolCapabilityPorts } from './capabilities/index.ts'
import { installProjectProductToolViews, installProjectProductUi, type ProjectConversationPresentation } from './product/index.tsx'
import { ProjectFileReaderOwner, ProjectFocusOwner, ProjectReadDomain, ProjectReadSessions, installProjectChat, type ProjectFileBinding } from './read/index.tsx'
import { ProjectSubagentDomain } from './subagent/index.tsx'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import { ProjectMainModelControl } from '../../client/ProjectMainModelControl.tsx'
import type { WorkspaceFileDiff } from '@deepseek-ai/dsh-workspace-changes/types'
import { en } from './native/locales/en.ts'
import { zh } from './native/locales/zh.ts'
import {
  MAX_RETAINED_CHILD_ASIDES, coordinateFocusKey, normalizeSubagentAddress, painted, record,
  resolveSubagentRootProof, subagentAsideKey, usableAsideFocus, verifySubagentCarrierOwner,
  verifySubagentCatalogAncestry, type AsideReturnFocus, type Focus, type ProjectChildAside,
  type SourceFocusIntent,
} from './full-domain-asides.ts'
import {
  ChildAsidePane, LiveModel, LivePane, NativePane, ProductRoot, ProjectPresetDock,
  ReadModel, ReaderPane, RecordedAside, SubagentAsides, SubmissionContent,
  installProjectNativePaneSeats,
} from './full-domain-panes.tsx'

export { MAX_RETAINED_CHILD_ASIDES, type AsideReturnFocus, type ProjectChildAside } from './full-domain-asides.ts'
export {
  ChildAsidePane, LiveModel, LivePane, NativePane, ProductRoot, ReadModel, ReaderPane,
  RecordedAside, SubagentAsides, SubmissionContent, installProjectNativePaneSeats,
}

export interface FullProjectProductRemote extends FullProjectClientRemotePort, ProjectsRemote {
  uiConfigurationStatus(signal?: AbortSignal): Promise<RemoteResult<ProjectUiConfigurationStatus>>
  uiWatchConfiguration(signal?: AbortSignal): RemoteStreamHandle<ProjectUiConfigurationStatus, never>
  uiCarrierAddress(request: ProjectUiTarget, signal?: AbortSignal): Promise<RemoteResult<ProjectUiCarrierAddress>>
  uiReadFileBytes(request: ProjectUiFileBytesRequest, signal?: AbortSignal): Promise<RemoteResult<WorkspaceFileBytes>>
  uiChangesSummary(request: ProjectUiChangesRequest, signal?: AbortSignal): Promise<RemoteResult<ProjectUiChangesSummary | undefined>>
  uiChangesDiff(request: ProjectUiChangesDiffRequest, signal?: AbortSignal): Promise<RemoteResult<WorkspaceFileDiff | undefined>>
  uiReadFile(request: ProjectUiFileReadRequest, signal?: AbortSignal): Promise<RemoteResult<WorkspaceFileText>>
}
export interface FullProjectClientDomainOptions {
  readonly remote: FullProjectProductRemote
  readonly connection: Pick<ConnectionHandle, 'generation'>
  readonly host: RemoteHostFacts
  readonly language?: string
  readonly preferences: ProjectClientPreferenceBridge
  /** Explicit user actions only. These methods carry paths, never private Agent objects or Session ids. */
  readonly externalFiles: Pick<NativeFileOpenPort, 'canOpenWorkspacePath' | 'openWorkspacePath'>
  /** Explicit root UI capability; never read from the private navigation service. */
  readonly pickWorkspaceDirectory?: () => Promise<string | null>
  readonly toggleGlobalSidebar?: () => void
  readonly revealProjects?: () => void
}

/** No root UI service is shadowed. Full product and native capability lifetimes belong to this Context. */
export class FullProjectClientDomain {
  readonly ctx: Context
  readonly sessions: ProjectSessions
  readonly remote: ProjectRemoteShim
  readonly fileReader: ProjectFileReaderOwner
  readonly focusOwner = new ProjectFocusOwner()
  readonly readers = new Set<ProjectReadDomain>()
  readonly continuityReaders = new Set<ProjectReadDomain>()
  readonly readerProjects = new Map<ProjectReadDomain, string>()
  readonly children = new Set<ProjectSubagentDomain>()
  readonly recordedAside = createSnapshotStore<{ readonly detail: ProjectDetail; readonly binding: ProjectFileBinding } | undefined>(undefined)
  readonly childAsides = createSnapshotStore<readonly ProjectChildAside[]>([])
  readonly selectedChild = createSnapshotStore<string | undefined>(undefined)
  private childNavigation = 0
  private focusContainer: HTMLElement | undefined
  private recordedReturnFocus: AsideReturnFocus | undefined
  private childReturnFocus: Map<string, AsideReturnFocus> | undefined
  private nativePresetPanes: Map<SessionBinding, number> | undefined
  readonly sourceFocus = createSnapshotStore<SourceFocusIntent | undefined>(undefined)
  /** Successful UI intents survive seat remounts; hidden/aborted/failed attempts never consume them. */
  readonly focusedSourceIntents = new WeakSet<SourceFocusIntent>()
  readonly focusedCoordinateIntents = new Set<string>()
  readonly configurationWarnings = createSnapshotStore<readonly string[]>([])
  readonly configurationFailure = createSnapshotStore<string | undefined>(undefined)
  readonly presentedFiles = {
    externalFiles: {
      canOpenWorkspacePath: () => this.options.externalFiles.canOpenWorkspacePath(),
      openWorkspacePath: (request: { readonly path: string }) => this.options.externalFiles.openWorkspacePath(request),
    },
    openFile: (id: import('@deepseek-ai/dsh-session/types').SessionId, path: string, settings?: { readonly line?: number }) => this.openPresentedFile(id, path, settings),
    readFileBytes: (id: import('@deepseek-ai/dsh-session/types').SessionId, path: string, settings: import('@deepseek-ai/dsh-api-workspace-files/types').WorkspaceByteReadOptions, signal?: AbortSignal) => this.options.remote.uiReadFileBytes({ sessionId: id, readonly: true, path, options: settings }, signal),
  }
  readonly changedFileReads = {
    summary: async (id: import('@deepseek-ai/dsh-session/types').SessionId, seq: number, signal?: AbortSignal) => {
      const result = await this.options.remote.uiChangesSummary({ sessionId: id, readonly: true, seq }, signal)
      if (!result.ok) throw result.error
      return result.value === undefined ? undefined : { ...result.value, files: [...result.value.files] }
    },
    diff: async (id: import('@deepseek-ai/dsh-session/types').SessionId, seq: number, index: number, signal?: AbortSignal) => {
      const result = await this.options.remote.uiChangesDiff({ sessionId: id, readonly: true, seq, index }, signal)
      if (!result.ok) throw result.error
      return result.value
    },
  }
  readonly drafts: ProjectDraftRegistry
  readonly failure = createSnapshotStore<string | undefined>(undefined)
  readonly navigationFailure = createSnapshotStore<string | undefined>(undefined)
  readonly submissionFailure = createSnapshotStore<Extract<ProjectInteractionSubmission, { status: 'failed' }> | undefined>(undefined)
  private navigationAttempt = 0
  /** Only an explicit navigation reports here; retained stream diagnostics never become a page notice. */
  private navigate(action: () => Promise<void>): void {
    const attempt = ++this.navigationAttempt
    this.navigationFailure.set(undefined)
    void action().catch(error => {
      console.error('[dsh-projects] navigation failed', error)
      if (attempt === this.navigationAttempt) this.navigationFailure.set(error instanceof Error ? error.message : String(error))
    })
  }
  readonly product: ReturnType<typeof installProjectProductUi>
  private readonly workspaces = createSnapshotStore<WorkspaceSnapshot>({ items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null })
  private readonly sourceBindings = new Map<string, ProjectFileBinding>()
  private readonly details = new Map<string, ProjectDetail>()
  private readonly readerContext = new Context()
  private readonly readSessions: ProjectReadSessions
  private capabilities: ProjectNativeCapabilities | undefined
  private unmount: (() => void) | undefined
  private unmountCapabilities: (() => void) | undefined
  private disposed = false
  private closing: Promise<void> | undefined
  private readonly pendingViewCleanup = new Set<Promise<void>>()

  static async create(options: FullProjectClientDomainOptions): Promise<FullProjectClientDomain> {
    const ctx = new Context()
    let domain: FullProjectClientDomain | undefined
    try {
      domain = new FullProjectClientDomain(options, ctx)
      await domain.initialize()
      return domain
    } catch (error) {
      // Assignment completes only after the constructor returns. A constructor
      // failure is covered by every owner registered on ctx as it is acquired;
      // initialized instances use the same ordered cleanup as normal unload.
      try { if (domain === undefined) await ctx.fiber.dispose(); else await domain.dispose() }
      catch (cleanupError) { console.error('[dsh-projects] full client construction cleanup failed', cleanupError) }
      throw error
    }
  }
  private constructor(readonly options: FullProjectClientDomainOptions, ctx: Context) {
    this.ctx = ctx
    // This is an independent root rather than a child fiber. Own it before
    // acquiring any service that may throw during construction.
    ctx.effect(() => () => this.readerContext.fiber.dispose(), 'Projects independent read context')
    this.remote = new ProjectRemoteShim(options.remote, options.connection, options.host, {
      full: options.remote,
      mode: 'live',
      captureTarget: id => this.captureTarget(id),
      statWorkspaceFile: (sessionId, path, signal) => options.remote.uiReadFileBytes({ sessionId, readonly: true, path, options: { range: { offset: 0, length: 0 } } }, signal),
    })
    ctx.effect(() => () => this.remote.dispose(), 'Projects full Remote')
    ctx.provide('remote', this.remote)
    ctx.provide('remote.sessionStatus', this.remote.sessionStatus)
    ctx.provide('connection', options.connection)
    const preferences = new ProjectClientPreferences(options.preferences)
    ctx.provide('configForms', preferences)
    ctx.effect(() => () => preferences.dispose(), 'Projects read-only preference bridge')
    ctx.provide('fileUpload', { upload: (...args: Parameters<ProjectRemoteShim['fileUpload']['upload']>) => this.drafts.upload(...args) })
    ctx.provide('uiWorkspace', { openSession: (target: import('@deepseek-ai/dsh-api-session-controller/client').SessionTarget) => this.openNativeSession(target), openWorkspace: async () => { throw new Error('Use the Projects workspace settings') } })
    installProjectNativeModules(ctx)
    applyRenderer(ctx)
    new UiResponsiveService(ctx)
    installProjectNativeAccess(ctx, {
      isWritable: sessionId => {
        if (this.disposed || this.sessions === undefined) return false
        try { return this.sessions.isCurrent(this.sessions.carrierAddress(sessionId)) }
        catch { return false }
      },
      subscribe: listener => this.sessions === undefined ? () => {} : this.sessions.list.subscribe(listener),
    })
    ctx.slots.provideRoot({ hooks: { workspaces: this.workspaces } })
    const locale = new LocaleRuntime(ctx); locale.register('common', { en, zh }); if (options.language !== undefined) locale.setLocale(options.language)
    ctx.provide('locale', locale); ctx.slots.installLocale(locale)
    applyFileDrag(ctx)
    this.sessions = new ProjectSessions(ctx, this.remote, { onBinding: binding => this.remote.retainInteractions(binding.sessionId),
      onCarrierInvalidated: (address, permanent) => { if (permanent) this.drafts?.invalidateLogical(address.projectId, address.logicalSessionId); this.fileReader?.invalidate() } })
    this.remote.attachSessions(this.sessions)
    ctx.effect(() => () => this.sessions.dispose(), 'Projects full Sessions')
    ctx.effect(() => this.remote.subscribeFailure(error => this.failure.set(error instanceof Error ? error.message : String(error))), 'Projects interaction failure surface')
    ctx.effect(() => this.remote.subscribeInteractionSubmission(state => {
      if (state.status === 'failed') {
        console.error('[dsh-projects] interaction submission unconfirmed', state.error)
        this.submissionFailure.set(state)
      } else if (state.status === 'submitting' || this.submissionFailure.getSnapshot()?.requestId === state.requestId) this.submissionFailure.set(undefined)
    }), 'Projects current interaction submission result')
    applyUiSession(ctx)
    applySessionStatus(ctx)
    this.readSessions = new ProjectReadSessions(this.readerContext, options.remote, options.connection, options.host)
    ctx.effect(() => () => this.readSessions.dispose(), 'Projects non-activating panel references')
    this.fileReader = new ProjectFileReaderOwner({ resolveBinding: id => this.sourceBindings.get(id),
      translate: ctx.locale.bind('projects'), subscribeLocale: listener => ctx.locale.subscribe(listener),
      readBytes: async (binding, path, signal) => {
        const result = await options.remote.uiReadFileBytes({ sessionId: SessionId(binding.hostSessionId), readonly: true, path, options: {} }, signal)
        if (!result.ok) throw result.error
        return result.value
      },
      read: async (request, range, signal): Promise<ProjectConversationFilePage> => {
        const result = await options.remote.uiReadFile({ sessionId: SessionId(request.hostSessionId), readonly: true, path: request.path, range: { offset: range?.offset } }, signal)
        if (!result.ok) throw result.error
        return { ...result.value, readAt: new Date().toISOString() }
      }, onReturnFocus: binding => this.focusInput(binding.hostSessionId) })
    ctx.effect(() => () => this.fileReader.dispose(), 'Projects unified FileReader')
    ctx.effect(() => () => this.focusOwner.dispose(), 'Projects exact source focus')
    // File gestures are handled by the exact Chat closure. Plan/child resources get a separate owner below.
    ctx.provide('sidebarRight', { openResource: (address: string, settings?: { params?: { line?: number } }) => { this.navigate(() => this.fileReader.openResource(address, settings)) }, openTab: () => { throw new Error('Projects private tab is not registered') } })
    this.drafts = applyProjectConversation(ctx, { maxConcurrentFileUploads: 2 }, { resolveCarrier: binding => this.sessions.resolveCarrier(binding), isCurrent: address => this.sessions.isCurrent(address),
      upload: (address, body, name, signal, progress) => {
        if (!this.sessions.isCurrent(address)) throw new Error('PROJECT_INPUT_STALE: upload carrier was replaced before dispatch')
        return this.remote.fileUpload.upload(SessionId(address.hostSessionId), body, name, signal, progress)
      } })
    installProjectChat(ctx, { fileReader: this.fileReader, focusOwner: this.focusOwner,
      replySessionLinkSource: id => {
        const source = this.sourceBindings.get(id)
        return source?.role === 'main' || source?.role === 'execution' ? { originProjectId: source.projectId, role: source.role } : undefined
      },
      renderCommunicationMessage: props => this.product.renderCommunicationMessage(props) })
    applyTools(ctx); applyAttachments(ctx)
    this.product = installProjectProductUi(ctx, { remote: options.remote, sessions: this.sessions, generation: options.connection.generation,
      files: options.externalFiles, fileReader: this.fileReader, adoptDetail: detail => this.adopt(detail),
      retainPanelSession: (id, info, readOnly) => {
        const options = { ...info, facets: { ...info.facets, conversation: true as const } }
        return readOnly ? this.readSessions.retain(id, options) : this.sessions.retain(id, options)
      },
      onLogicalBinding: binding => this.bindLogical(binding),
      onSourceFocus: ({ detail, source, read }) => {
        const target = projectSourceNavigation(detail, source, read)
        const navigation = this.product.actions.hooks.projectNavigation.getSnapshot()
        const coordinate = navigation?.detail.project.id === detail.project.id && target !== undefined
          && target.kind === navigation.target.kind && target.sessionId === navigation.target.sessionId
          && target.focusEventSeq !== undefined && target.focusEventSeq === navigation.target.focusEventSeq
          && target.focusMessageId === navigation.target.focusMessageId
          ? coordinateFocusKey(source.hostSessionId, { id: navigation.id, eventSeq: target.focusEventSeq, messageId: target.focusMessageId }) : undefined
        this.sourceFocus.set({ revision: (this.sourceFocus.getSnapshot()?.revision ?? 0) + 1, detail, source, coordinate })
      },
      beforePermanentDelete: intent => {
        const detail = this.details.get(intent.request.projectId)
        if (detail !== undefined) {
          for (const logical of detail.sessions) if (intent.kind === 'project' || logical.id === intent.request.sessionId) this.drafts.invalidateLogical(detail.project.id, logical.id)
        }
        this.clearRecordedAside(record => record.detail.project.id === intent.request.projectId
          && (intent.kind === 'project' || record.binding.sessionId === intent.request.sessionId))
        this.purgeChildAsides(aside => aside.rootProof.projectId === intent.request.projectId
          && (intent.kind === 'project' || aside.rootProof.logicalSessionId === intent.request.sessionId))
      },
      sourceInvalidated: () => { this.fileReader.invalidate() },
      renderConversation: (panel, presentation) => this.renderConversation(panel, presentation),
      renderSourceConversation: (detail, source) => this.renderSource(detail, source),
      renderMainModelControl: panel => panel.readOnly ? <ReadModel reference={panel.reference} translate={ctx.locale.bind('projects')} /> : <LiveModel panel={panel} />,
      acquireModelDirectory: reference => ({ ready: reference.ready.then(() => this.ctx.modelDirectories.directoryFor(reference.sessionId)), release: () => {} }),
      focusInput: id => this.focusInput(id), openCommunicationFile: (path, context) => this.openCommunicationFile(path, context),
      resolveCommunicationInvocation: (request, signal) => this.resolveCommunicationInvocation(request, signal),
      subscribeCommunicationChanges: (id, refresh) => this.sessions.binding(SessionId(id))?.eventSource.subscribe(refresh) ?? (() => {}),
      pickWorkspaceDirectory: options.pickWorkspaceDirectory,
      toggleGlobalSidebar: options.toggleGlobalSidebar, revealProjects: options.revealProjects })
    ctx.effect(() => () => this.product.dispose(), 'Projects full product UI')
    ctx.effect(() => this.product.actions.hooks.projectNavigation.subscribe(() => {
      this.navigationAttempt++
      this.navigationFailure.set(undefined)
      this.submissionFailure.set(undefined)
    }), 'Projects navigation notice lifetime')
    ctx.effect(() => this.product.actions.hooks.projectDetail.subscribe(() => {
      if (this.product.actions.hooks.projectDetail.getSnapshot() === undefined) {
        this.clearRecordedAside(() => true)
        this.purgeChildAsides(() => true)
      }
    }), 'Projects child aside lifetime')
    ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'projects-native-preset', order: 9 }, ProjectPresetDock))
    ctx.slots.inject('projects.native.conversation', () => ctx.slots.register({ name: 'projects.native.conversation', locale: 'projects', children: {
      'projects.native.session.actions': { kind: 'list', scope: 'session' }, 'projects.native.preset': { kind: 'single', scope: 'session-maybe' },
    } }, props => <NativePane {...props} domain={this} />))
    installProjectNativePaneSeats(ctx)
    ctx.slots.inject('projects.native.model', () => ctx.slots.register({ name: 'projects.native.model', locale: 'projects', inject: sessionId => ({
      acquireDirectory: () => { const reference = this.sessions.retain(sessionId, { source: 'projectsPanel' }); return {
        ready: reference.ready.then(() => this.ctx.modelDirectories.directoryFor(sessionId)), release: () => reference.release(),
      } }, generation: options.connection.generation,
    }) }, ProjectMainModelControl))
    ctx.slots.register({ name: 'root', locale: 'projects', inject: () => ({ domain: this }), children: { main: { kind: 'keyed', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' },
      'projects.native.conversation': { kind: 'single', scope: 'session' }, 'projects.native.model': { kind: 'single', scope: 'session' } } }, ProductRoot)
    let previous = options.connection.generation.getSnapshot()
    ctx.effect(() => options.connection.generation.subscribe(() => { const next = options.connection.generation.getSnapshot(); if (next === previous) return; previous = next; if (next === undefined) return; ctx.emit('connection/reset'); this.sessions.reconnect(); this.remote.restartInteractions() }), 'Projects full connection')
  }
  private async initialize(): Promise<void> {
    await this.ctx.inject(['conversation'], () => {})
    this.capabilities = await installProjectNativeCapabilities(this.ctx, { mode: 'live', remote: this.remote,
      openResourceFallback: (url, settings) => { this.navigate(() => this.fileReader.openResource(url, settings)) },
      selectedTools: { remote: this.remote, uiWorkspace: { openSession: target => this.openNativeSession(target) }, openSubagentAside: address => { this.navigate(() => this.openSubagentAside(address)) } },
      currentSessionPickers: { permissionPresets: this.remote.permissionPresets, isProjectPaneCurrent: binding => this.isProjectPresetPaneCurrent(binding), agentPresets: { list: () => this.remote.agentPresets.list(), select: (binding, preset) => this.remote.captureAgentPreset(binding)(preset) }, developerTools: this.options.preferences.developerTools },
      presentedFiles: this.presentedFiles,
      changedFiles: { ...this.changedFileReads, openFile: (id, path, settings) => this.openPresentedFile(id, path, settings) } })
    this.sessions.start(); this.remote.start()
    const abort = new AbortController()
    const statuses = this.options.remote.uiWatchConfiguration(abort.signal)
    this.ctx.effect(() => () => { abort.abort(); statuses.dispose() }, 'Projects configuration publication observation')
    void (async () => { try { for await (const status of statuses) {
      if (abort.signal.aborted) return
      this.configurationWarnings.set(status.warnings ?? [])
      this.configurationFailure.set(status.publication?.status === 'failed' ? this.ctx.locale.bind('projects')('p5.configuration.previousConfigurationKept', { error: status.publication.error ?? this.ctx.locale.bind('projects')('p5.configuration.refreshFailed') }) : undefined)
    } } catch (error) { if (!abort.signal.aborted) this.configurationFailure.set(error instanceof Error ? error.message : String(error)) } })()
  }
  private captureTarget(id: import('@deepseek-ai/dsh-session/types').SessionId): ProjectUiTarget {
    const carrier = this.sessions.carrierAddress(id)
    return { sessionId: id, carrier, ...(!this.sessions.isCurrent(carrier) ? { readonly: true } : {}) }
  }
  adopt(detail: ProjectDetail): void {
    this.details.set(detail.project.id, detail); this.sessions.adoptDetail(detail)
    this.clearRecordedAside(record => {
      if (record.detail.project.id !== detail.project.id) return true
      if (detail.project.sourceLifecycle?.kind === 'deleted') return true
      if (detail.unavailableSources.some(source => source.hostSessionId === record.binding.hostSessionId)) return true
      const logical = detail.sessions.find(row => row.id === record.binding.sessionId)
      if (logical === undefined) return true
      if (logical.carriers === undefined) return false
      return !logical.carriers.some(carrier => carrier.hostSessionId === record.binding.hostSessionId
        && carrier.sessionCreatedAt === record.binding.sessionCreatedAt && carrier.sourceKind === 'available')
    })
    this.purgeChildAsides(aside => {
      if (aside.rootProof.projectId !== detail.project.id) return true
      if (detail.project.sourceLifecycle?.kind === 'deleted') return true
      if (detail.unavailableSources.some(source => source.hostSessionId === aside.rootProof.hostSessionId)) return true
      const root = detail.sessions.find(row => row.id === aside.rootProof.logicalSessionId)
      if (root === undefined) return true
      if (root.carriers === undefined) return false
      return !root.carriers.some(carrier => carrier.hostSessionId === aside.rootProof.hostSessionId
        && carrier.sessionCreatedAt === aside.rootProof.sessionCreatedAt && carrier.sourceKind === 'available')
    })
    for (const [id, binding] of this.sourceBindings) {
      if (binding.projectId !== detail.project.id) continue
      const aside = this.childAsides.getSnapshot().find(row => row.childSource.hostSessionId === id)
      const root = aside === undefined ? undefined : detail.sessions.find(row => row.id === aside.rootProof.logicalSessionId)
      const availableRoot = aside !== undefined && root?.carriers?.some(carrier => carrier.hostSessionId === aside.rootProof.hostSessionId && carrier.sessionCreatedAt === aside.rootProof.sessionCreatedAt && carrier.sourceKind === 'available')
        && !detail.unavailableSources.some(source => source.hostSessionId === aside.rootProof.hostSessionId)
      if (aside === undefined || !availableRoot || detail.project.sourceLifecycle?.kind === 'deleted') this.sourceBindings.delete(id)
    }
    for (const logical of detail.sessions) for (const carrier of logical.carriers ?? []) {
      if (carrier.sourceKind !== 'available' || carrier.sessionCreatedAt === undefined || detail.unavailableSources.some(row => row.hostSessionId === carrier.hostSessionId)) continue
      const binding: ProjectFileBinding = { projectId: detail.project.id, sessionId: logical.id, hostSessionId: carrier.hostSessionId,
        sessionCreatedAt: carrier.sessionCreatedAt, role: logical.role, sessionTitle: logical.title }
      this.sourceBindings.set(binding.hostSessionId, binding); this.readSessions.adopt(binding, detail.project.workspace?.path)
    }
    this.fileReader.invalidate()
    this.workspaces.set({ items: [{ workspaceId: `projects:${detail.project.id}` as WorkspaceId, path: detail.project.workspace?.path ?? '', title: detail.project.name,
      sessionIds: detail.sessions.map(row => SessionId(row.hostSessionId)), createdAt: detail.project.createdAt, updatedAt: detail.project.updatedAt }], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null })
    for (const reader of this.readers) if (this.readerProjects.get(reader) === detail.project.id) reader.adopt(detail)
    if (this.continuityReaders !== undefined) for (const reader of this.continuityReaders) if (this.readerProjects.get(reader) === detail.project.id) reader.adopt(detail)
  }
  private async bindLogical(binding: ProjectLogicalBinding): Promise<void> {
    await binding.reference.ready
    if (binding.readOnly) return
    this.drafts.bind(this.sessions.carrierAddress(binding.reference.sessionId))
  }
  private renderConversation(panel: ProjectPanelReference, presentation: ProjectConversationPresentation): ReactNode {
    if (!presentation.readOnly) return <LivePane panel={panel} focus={presentation.focus} visible={presentation.visible} projectName={presentation.projectName} />
    const exact = this.sourceBindings.get(panel.session.hostSessionId)
    if (exact === undefined) return <p role="alert">{this.ctx.locale.bind('projects')('p5.reading.originalIdentityUnconfirmed')}</p>
    return <ReaderPane translate={this.ctx.locale.bind('projects')} domain={this} detail={panel.detail} binding={exact} focus={presentation.focus} visible={presentation.visible} />
  }
  private renderSource(detail: ProjectDetail, source: NativeEventSource): ReactNode {
    const exact = this.sourceBindings.get(source.hostSessionId)
    if (exact === undefined || exact.sessionCreatedAt !== source.sessionCreatedAt || exact.projectId !== source.projectId || exact.sessionId !== source.sessionId) return <p role="alert">{this.ctx.locale.bind('projects')('p5.reading.sourceIdentityInvalid')}</p>
    return <ReaderPane translate={this.ctx.locale.bind('projects')} domain={this} detail={detail} binding={exact} source={source} />
  }
  setLocale(language: string): void {
    this.ctx.locale.setLocale(language)
    for (const reader of this.readers) reader.ctx.locale.setLocale(language)
    if (this.continuityReaders !== undefined) for (const reader of this.continuityReaders) reader.ctx.locale.setLocale(language)
    for (const child of this.children) child.ctx.locale.setLocale(language)
  }
  focusInput(id: string): void { const binding = this.sessions.binding(SessionId(id)); if (binding !== undefined) this.ctx.conversation.input.for(binding.ctx).focus() }
  /** A real visible live pane, independent of the ordinary DSH mainView retain source. */
  retainNativePresetPane(binding: SessionBinding): () => void {
    const panes = this.nativePresetPanes ??= new Map()
    panes.set(binding, (panes.get(binding) ?? 0) + 1)
    let released = false
    return () => { if (released) return; released = true; const count = (panes.get(binding) ?? 0) - 1; if (count <= 0) panes.delete(binding); else panes.set(binding, count) }
  }
  isProjectPresetPaneCurrent(binding: SessionBinding): boolean {
    if (this.disposed || !this.nativePresetPanes?.has(binding) || this.sessions.binding(binding.sessionId) !== binding) return false
    try { return this.sessions.isCurrent(this.sessions.resolveCarrier(binding)) } catch { return false }
  }
  async focusSource(detail: ProjectDetail, source: NativeProjectSource, owner = this.focusOwner, signal?: AbortSignal, nativeBinding?: SessionBinding): Promise<void> {
    const result = await this.options.remote.readSource({ projectId: detail.project.id, source }, signal)
    if (!result.ok) throw result.error
    const binding = this.sourceBindings.get(source.hostSessionId); if (binding === undefined) throw new Error('PROJECT_SOURCE_UNAVAILABLE')
    await painted(signal); await owner.focus({ binding, source, read: result.value, nativeBinding }, signal)
  }
  async focusCoordinate(id: import('@deepseek-ai/dsh-session/types').SessionId, focus: NonNullable<Focus>, signal: AbortSignal, owner = this.focusOwner, captured?: SessionBinding): Promise<void> {
    const binding = captured ?? this.sessions.binding(id)
    if (binding === undefined) throw new Error('PROJECT_SOURCE_SCOPE_ENDED')
    await binding.session.loadThrough(SessionSeq(focus.eventSeq)); signal.throwIfAborted()
    const exact = this.sourceBindings.get(id); const detail = exact === undefined ? undefined : this.details.get(exact.projectId)
    if (exact === undefined || detail === undefined) throw new Error('PROJECT_SOURCE_UNAVAILABLE')
    const event = binding.eventSource.getSnapshot().entries.find(row => row.event.seq === focus.eventSeq)?.event
    if (event === undefined) throw new Error('PROJECT_SOURCE_EVENT_NOT_FOUND')
    const data = record(event.data), message = record(data?.message), messageSource = record(message?.source)
    const messageId = focus.messageId ?? (typeof data?.id === 'string' ? data.id : typeof message?.id === 'string' ? message.id : undefined)
    const callId = typeof data?.callId === 'string' ? data.callId : typeof messageSource?.callId === 'string' ? messageSource.callId : undefined
    const source: NativeProjectSource | undefined = messageId !== undefined ? { kind: 'message', hostSessionId: id, messageId }
      : callId !== undefined ? { kind: 'tool', hostSessionId: id, toolCallId: callId } : undefined
    if (source === undefined) throw new Error('PROJECT_SOURCE_HAS_NO_EXACT_IDENTITY')
    const read = await this.options.remote.readSource({ projectId: detail.project.id, source }, signal)
    if (!read.ok) throw read.error
    if (!read.value.items.some(item => item.isTarget && item.seq === focus.eventSeq && (focus.messageId === undefined || item.messageId === focus.messageId))) throw new Error('PROJECT_SOURCE_COORDINATES_CHANGED')
    await painted(signal); await owner.focus({ binding: exact, source, read: read.value, nativeBinding: binding }, signal)
  }
  async openPresentedFile(id: import('@deepseek-ai/dsh-session/types').SessionId, path: string, settings?: { readonly line?: number }): Promise<void> {
    const binding = this.sourceBindings.get(id); if (binding === undefined) throw new Error('PROJECT_PRESENT_SOURCE_UNAVAILABLE')
    await this.fileReader.openFile(binding, path, settings)
  }
  private async openCommunicationFile(path: string, context: ProjectCommunicationFileContext): Promise<void> {
    const holder = context.record.holder
    const exact = this.sourceBindings.get(holder.hostSessionId)
    if (exact === undefined || exact.sessionCreatedAt !== holder.sessionCreatedAt || exact.projectId !== context.projectId) throw new Error('PROJECT_COMMUNICATION_HOLDER_UNAVAILABLE')
    await this.fileReader.openFile(exact, path)
  }
  private async resolveCommunicationInvocation(query: Parameters<ProjectCommunicationInjected['resolveCommunicationInvocation']>[0], signal: AbortSignal, captured?: SessionBinding): Promise<ReadProjectCommunicationRequest | undefined> {
    signal.throwIfAborted()
    const binding = captured ?? this.sessions.binding(SessionId(query.holderHostSessionId)); if (binding === undefined || binding.sessionId !== query.holderHostSessionId) return undefined
    const entries = binding.eventSource.getSnapshot().entries
    if (query.phase === 'result' && query.eventSeq !== undefined) {
      const event = entries.find(row => row.event.seq === query.eventSeq)?.event
      const data = record(event?.data), message = record(data?.message), source = record(message?.source)
      if (event !== undefined && (data?.callId === query.callId || data?.subCallId === query.callId || source?.callId === query.callId)) return { holderHostSessionId: query.holderHostSessionId, locator: { kind: 'sender-result', resultEventSeq: query.eventSeq, callId: query.callId } }
    }
    const starts = entries.flatMap(row => {
      const event = row.event as { readonly type: string; readonly seq: number; readonly data: unknown }; const data = record(event.data)
      if (data?.name !== 'project_send_message' || query.eventSeq !== undefined && event.seq !== query.eventSeq) return []
      const callId = event.type === 'tool/call' ? data.callId : event.type === 'tool/ptc-dispatch-start' ? data.subCallId : undefined
      if (callId !== query.callId) return []
      return [{ seq: event.seq, rootCallId: event.type === 'tool/call' ? callId : data.rootCallId }]
    })
    if (starts.length !== 1 || typeof starts[0]?.rootCallId !== 'string') return undefined
    const address = this.sourceBindings.get(binding.sessionId); if (address === undefined) return undefined
    return { holderHostSessionId: query.holderHostSessionId, locator: { kind: 'sender', startEventSeq: starts[0].seq, callId: query.callId, rootCallId: starts[0].rootCallId,
      invocationSource: { sessionId: binding.sessionId, sessionCreatedAt: address.sessionCreatedAt, startEventSeq: SessionSeq(starts[0].seq), callId: brandString<ToolCallId>(query.callId), rootCallId: brandString<ToolCallId>(starts[0].rootCallId) } } }
  }
  /** Historical cards own their actual native binding; no live lookup is used as a substitute. */
  installReadToolViews(ctx: Context, binding: SessionBinding): void {
    const stop = installProjectProductToolViews(ctx, { ...this.product.communicationPorts,
      resolveCommunicationInvocation: (query, signal) => this.resolveCommunicationInvocation(query, signal, binding),
      subscribeCommunicationChanges: (id, refresh) => id === binding.sessionId ? binding.eventSource.subscribe(refresh) : () => {},
    })
    ctx.effect(() => stop, 'Projects source-owned business tool cards')
  }
  readOnlyToolViews(): ProjectNativeToolCapabilityPorts {
    return { remote: {
      skills: { list: (request, signal) => this.options.remote.uiSkills(request, signal) },
      job: { list: (request, signal) => this.options.remote.uiJobList(request, signal), follow: (request, signal) => this.options.remote.uiJobFollow(request, signal),
        kill: async () => { throw new Error('PROJECT_READ_ONLY: recorded job controls cannot mutate') } },
    }, uiWorkspace: { openSession: target => { this.navigate(() => this.openNativeSession(target)) } },
      openSubagentAside: address => { this.navigate(() => this.openSubagentAside(address)) } }
  }
  private asideRootCurrent(root: CarrierAddress, wasCurrent: boolean): boolean {
    try { return sameCarrier(this.sessions.carrierAddress(SessionId(root.hostSessionId)), root) && (!wasCurrent || this.sessions.isCurrent(root)) }
    catch { return false }
  }
  /** Capture before hiding an old Aside or awaiting a catalog; the native content marks its exact Session. */
  private captureAsideReturnFocus(fallback?: CarrierAddress): AsideReturnFocus {
    const container = this.focusContainer
    const active = container?.ownerDocument.activeElement
    const opener = active !== undefined && active instanceof HTMLElement && container?.contains(active) ? active : undefined
    const source = opener?.closest('[data-conversation-session], [data-project-native-actions]')
    const sourceId = source?.getAttribute('data-conversation-session') ?? source?.getAttribute('data-project-native-actions')
    const parent = sourceId === undefined ? undefined : this.childAsides.getSnapshot().find(row => row.address.childSessionId === sourceId)
    let root = parent === undefined ? undefined : this.childReturnFocus?.get(parent.key)?.root ?? parent.rootProof
    if (opener?.closest('.projects-ui__stock-aside--recorded') != null) root = this.recordedReturnFocus?.root
    if (root === undefined) {
      const id = sourceId ?? this.ctx?.uiSession?.adapter.current.getSnapshot().key
      if (typeof id === 'string') { try { root = this.sessions.carrierAddress(SessionId(id)) } catch { /* A read-only source has no live root input. */ } }
    }
    // A known-but-unresolvable native source cannot borrow the target's unrelated composer.
    if (sourceId == null) root ??= fallback
    return { opener, root: root === undefined ? undefined : Object.freeze({ ...root }), rootWasCurrent: root === undefined ? false : this.sessions.isCurrent(root) }
  }
  private returnAsideFocus(origin: AsideReturnFocus | undefined, navigation: number): void {
    if (origin === undefined) return
    queueMicrotask(() => {
      const container = this.focusContainer
      if (this.disposed || navigation !== this.childNavigation || container === undefined
        || origin.root !== undefined && !this.asideRootCurrent(origin.root, origin.rootWasCurrent)) return
      if (origin.opener !== undefined && usableAsideFocus(origin.opener, container)) { origin.opener.focus({ preventScroll: true }); return }
      const root = origin.root
      if (root === undefined || !this.sessions.isCurrent(root)) return
      // Only a visible composer in the captured exact native root may receive the public input focus verb.
      const seat = [...container.querySelectorAll<HTMLElement>('[data-conversation-session]')].find(element => element.getAttribute('data-conversation-session') === root.hostSessionId && usableAsideFocus(element, container))
      const composer = seat?.querySelector<HTMLElement>('[contenteditable="true"][role="textbox"]')
      if (composer !== undefined && composer !== null && usableAsideFocus(composer, container)) this.focusInput(root.hostSessionId)
    })
  }
  private clearRecordedAside(shouldClear: (record: { readonly detail: ProjectDetail; readonly binding: ProjectFileBinding }) => boolean): void {
    const current = this.recordedAside.getSnapshot()
    if (current === undefined || !shouldClear(current)) return
    this.recordedReturnFocus = undefined
    this.recordedAside.set(undefined)
  }
  closeRecordedAside(expected = this.recordedAside.getSnapshot()): void {
    if (this.disposed || expected === undefined || this.recordedAside.getSnapshot() !== expected) return
    const origin = this.recordedReturnFocus
    this.recordedReturnFocus = undefined
    this.recordedAside.set(undefined)
    this.returnAsideFocus(origin, ++this.childNavigation)
  }
  private isProjectSessionBinding(hostSessionId: string): boolean {
    for (const detail of this.details?.values() ?? []) {
      for (const logical of detail.sessions ?? []) {
        if (logical.hostSessionId === hostSessionId) return true
        if (logical.carriers?.some(carrier => carrier.hostSessionId === hostSessionId)) return true
      }
    }
    return false
  }
  private cleanupEvictedChildAsides(evicted: readonly ProjectChildAside[], remaining: readonly ProjectChildAside[]): void {
    if (evicted.length === 0) return
    const remainingChildHosts = new Set(remaining.map(item => item.childSource?.hostSessionId).filter((id): id is string => id !== undefined))
    const recordedHost = this.recordedAside?.getSnapshot()?.binding.hostSessionId
    for (const entry of evicted) {
      this.childReturnFocus?.delete(entry.key)
      const hostSessionId = entry.childSource?.hostSessionId
      if (
        hostSessionId === undefined ||
        remainingChildHosts.has(hostSessionId) ||
        recordedHost === hostSessionId ||
        this.isProjectSessionBinding(hostSessionId)
      ) continue
      const existing = this.sourceBindings?.get(hostSessionId)
      if (existing === entry.childSource || (existing !== undefined && existing.hostSessionId === hostSessionId)) {
        this.sourceBindings?.delete(hostSessionId)
      }
    }
  }
  private protectedChildAsideKeys(entries: readonly ProjectChildAside[], seeds: readonly (string | undefined)[]): Set<string> {
    const byKey = new Map(entries.map(item => [item.key, item]))
    const protectedKeys = new Set<string>()
    const queue: ProjectChildAside[] = []
    for (const key of seeds) {
      if (key === undefined || protectedKeys.has(key)) continue
      protectedKeys.add(key)
      const item = byKey.get(key)
      if (item !== undefined) queue.push(item)
    }
    while (queue.length > 0) {
      const current = queue.shift()!
      for (const candidate of entries) {
        if (protectedKeys.has(candidate.key)) continue
        if (
          candidate.address.childSessionId === current.address.parentSessionId &&
          candidate.rootProof !== undefined &&
          current.rootProof !== undefined &&
          sameCarrier(candidate.rootProof, current.rootProof)
        ) {
          protectedKeys.add(candidate.key)
          queue.push(candidate)
        }
      }
    }
    return protectedKeys
  }
  private touchChildAside(key: string): void {
    const current = this.childAsides.getSnapshot()
    const index = current.findIndex(item => item.key === key)
    if (index < 0 || index === current.length - 1) return
    const next = [...current]
    const [touched] = next.splice(index, 1)
    if (touched !== undefined) next.push(touched)
    this.childAsides.set(next)
  }
  private purgeChildAsides(shouldRemove: (entry: ProjectChildAside) => boolean): void {
    const current = this.childAsides.getSnapshot()
    if (current.length === 0) return
    const kept: ProjectChildAside[] = []
    const removed: ProjectChildAside[] = []
    for (const entry of current) {
      if (shouldRemove(entry)) removed.push(entry)
      else kept.push(entry)
    }
    if (removed.length === 0) return
    this.cleanupEvictedChildAsides(removed, kept)
    const keptKeys = new Set(kept.map(entry => entry.key))
    const selected = this.selectedChild.getSnapshot()
    if (selected !== undefined && !keptKeys.has(selected)) this.selectedChild.set(undefined)
    this.childAsides.set(kept)
  }
  closeSubagentAside(key: string): void {
    if (this.disposed || this.selectedChild.getSnapshot() !== key) return
    const origin = this.childReturnFocus?.get(key)
    this.childReturnFocus?.delete(key)
    this.selectedChild.set(undefined)
    this.returnAsideFocus(origin, ++this.childNavigation)
  }
  appendChildAside(entry: ProjectChildAside): void {
    const current = this.childAsides.getSnapshot()
    if (current.some(item => item.key === entry.key)) { this.touchChildAside(entry.key); return }
    const next = [...current, entry]
    if (next.length > MAX_RETAINED_CHILD_ASIDES) {
      const selected = this.selectedChild.getSnapshot()
      const protectedKeys = this.protectedChildAsideKeys(next, [entry.key, selected])
      const evictedEntries: ProjectChildAside[] = []
      while (next.length > MAX_RETAINED_CHILD_ASIDES) {
        const index = next.findIndex(item => !protectedKeys.has(item.key))
        if (index < 0) break
        const [evicted] = next.splice(index, 1)
        if (evicted !== undefined) evictedEntries.push(evicted)
      }
      this.cleanupEvictedChildAsides(evictedEntries, next)
    }
    this.childAsides.set(next)
  }
  async openNativeSession(target: import('@deepseek-ai/dsh-api-session-controller/client').SessionTarget): Promise<void> {
    if (typeof target !== 'string') { await this.openSubagentAside(target); return }
    if (this.disposed) throw new Error('PROJECT_CLIENT_DISPOSED')
    const origin = this.captureAsideReturnFocus()
    ++this.childNavigation
    const exact = this.sourceBindings.get(target)
    if (exact === undefined) throw new Error('PROJECT_SESSION_TARGET_UNAVAILABLE')
    const detail = this.details.get(exact.projectId)
    const logical = detail?.sessions.find(row => row.id === exact.sessionId)
    if (detail === undefined || logical === undefined) throw new Error('PROJECT_SESSION_OWNER_UNAVAILABLE')
    if (logical.hostSessionId !== exact.hostSessionId) {
      this.recordedReturnFocus = origin
      this.selectedChild.set(undefined)
      this.recordedAside.set({ detail, binding: exact })
      return
    }
    await this.product.actions.openTarget(exact.projectId, { kind: exact.role ?? 'execution', sessionId: exact.sessionId },
      { hostSessionId: exact.hostSessionId, sessionCreatedAt: exact.sessionCreatedAt })
  }
  async openSubagentAside(rawAddress: SubagentAddress): Promise<void> {
    if (this.disposed) throw new Error('PROJECT_CLIENT_DISPOSED')
    const address = normalizeSubagentAddress(rawAddress)
    const navigation = ++this.childNavigation
    // A native root catalog can expand an unopened child. Its captured projection
    // path locates a candidate root; the recursive Host catalog must still prove every edge.
    const { rootProof, hints, unchangedCatalogs } = resolveSubagentRootProof({
      address,
      childAsides: this.childAsides.getSnapshot(),
      resolveCarrierAddress: id => {
        try { return this.sessions.carrierAddress(id) } catch { return undefined }
      },
      getProjectionsBySession: () => this.sessions.list.getSnapshot().projectionsBySession,
    })
    const rootWasCurrent = this.sessions.isCurrent(rootProof)
    const origin = this.captureAsideReturnFocus(rootProof)
    this.recordedReturnFocus = undefined
    this.recordedAside.set(undefined)
    const detail = this.details.get(rootProof.projectId)
    if (detail === undefined) throw new Error('PROJECT_SUBAGENT_OWNER_UNAVAILABLE')
    const rootBinding = hints.length === 0 ? undefined : this.sessions.binding(SessionId(rootProof.hostSessionId))
    const rootWasVisible = rootBinding !== undefined && this.nativePresetPanes?.has(rootBinding) === true
    const sourceNavigation = hints.length === 0 ? undefined : this.product.actions.hooks.projectNavigation
    const sourceSelection = sourceNavigation?.getSnapshot()
    const assertHintSource = () => {
      if (hints.length === 0) return
      const current = this.details.get(rootProof.projectId)
      const logical = current?.sessions.find(row => row.id === rootProof.logicalSessionId)
      const available = logical?.carriers?.some(row => row.hostSessionId === rootProof.hostSessionId && row.sessionCreatedAt === rootProof.sessionCreatedAt
        && row.sequence === rootProof.carrierEpoch && row.sourceKind === 'available')
      if (!available || current?.project.sourceLifecycle?.kind === 'deleted' || current?.unavailableSources.some(row => row.hostSessionId === rootProof.hostSessionId)
        || !this.asideRootCurrent(rootProof, rootWasCurrent) || unchangedCatalogs.some(check => !check())
        || sourceNavigation?.getSnapshot() !== sourceSelection
        || rootWasVisible && (rootBinding === undefined || this.sessions.binding(SessionId(rootProof.hostSessionId)) !== rootBinding || !this.nativePresetPanes?.has(rootBinding))) {
        throw new Error('PROJECT_SUBAGENT_SOURCE_CHANGED')
      }
    }
    assertHintSource()
    const key = subagentAsideKey(address, rootProof)
    const existing = this.childAsides.getSnapshot().find(row => row.key === key)
    if (existing !== undefined && hints.length === 0) { this.touchChildAside(key); (this.childReturnFocus ??= new Map()).set(key, origin); this.selectedChild.set(key); return }
    const catalog = await this.options.remote.uiSubagentCatalog({ sessionId: SessionId(rootProof.hostSessionId), readonly: true })
    if (!catalog.ok) throw catalog.error
    assertHintSource()
    const info = verifySubagentCatalogAncestry(catalog.value, address, rootProof.hostSessionId, hints)
    const carrier = await this.options.remote.uiCarrierAddress({ sessionId: address.childSessionId, readonly: true })
    if (!carrier.ok) throw carrier.error
    assertHintSource()
    verifySubagentCarrierOwner(carrier.value, address, rootProof, info, existing)
    if (this.disposed) throw new Error('PROJECT_CLIENT_DISPOSED')
    if (!this.asideRootCurrent(rootProof, rootWasCurrent)
      || origin.root !== undefined && !this.asideRootCurrent(origin.root, origin.rootWasCurrent)) return
    // Another navigation may have committed this same exact child during the reads.
    if (this.childAsides.getSnapshot().some(row => row.key === key)) {
      this.touchChildAside(key)
      if (navigation === this.childNavigation) { (this.childReturnFocus ??= new Map()).set(key, origin); this.selectedChild.set(key) }
      return
    }
    const rootSource = this.sourceBindings.get(rootProof.hostSessionId)
    const childSource: ProjectFileBinding = { projectId: rootProof.projectId, sessionId: rootProof.logicalSessionId,
      hostSessionId: address.childSessionId, sessionCreatedAt: info.sessionCreatedAt, role: rootSource?.role, sessionTitle: address.childSessionId }
    this.sourceBindings.set(childSource.hostSessionId, childSource)
    const entry = { key, address: Object.freeze({ ...address }), rootProof: Object.freeze({ ...rootProof }), childSource, detail }
    this.appendChildAside(entry)
    if (navigation === this.childNavigation) { (this.childReturnFocus ??= new Map()).set(key, origin); this.selectedChild.set(key) }
  }
  async mount(container: HTMLElement): Promise<() => void> {
    if (this.disposed || this.unmount !== undefined) throw new Error('Projects full client cannot mount')
    this.focusContainer = container
    this.unmount = this.ctx.uiRenderer.mount(container)
    try { this.unmountCapabilities = this.capabilities?.mount(container) } catch (error) { this.unmount(); this.unmount = undefined; this.focusContainer = undefined; throw error }
    const stop = () => { ++this.childNavigation; this.focusContainer = undefined; this.recordedReturnFocus = undefined; this.childReturnFocus?.clear(); this.nativePresetPanes?.clear(); this.unmountCapabilities?.(); this.unmountCapabilities = undefined; this.unmount?.(); this.unmount = undefined }
    return stop
  }
  /** React cleanup may defer native unmount out of a parent commit; the Domain still owns its promise. */
  retireView(view: ProjectReadDomain | ProjectSubagentDomain, unmount?: () => void): void {
    const cleanup = Promise.resolve().then(async () => {
      try { unmount?.() } finally { await view.dispose() }
    }).finally(() => {
      this.readers.delete(view as ProjectReadDomain); this.continuityReaders?.delete(view as ProjectReadDomain); this.children.delete(view as ProjectSubagentDomain)
      this.readerProjects.delete(view as ProjectReadDomain); this.pendingViewCleanup.delete(cleanup)
    })
    this.pendingViewCleanup.add(cleanup)
    void cleanup.catch(error => { console.error('[dsh-projects] native view cleanup failed', error) })
  }
  dispose(): Promise<void> {
    if (this.closing !== undefined) return this.closing
    this.disposed = true
    ++this.childNavigation
    this.focusContainer = undefined; this.recordedReturnFocus = undefined; this.childReturnFocus?.clear(); this.nativePresetPanes?.clear()
    return this.closing = this.closeOwned()
  }
  private async closeOwned(): Promise<void> {
    const failures: unknown[] = []
    const close = async (operation: () => void | Promise<void>) => { try { await operation() } catch (error) { failures.push(error) } }
    await close(() => { this.unmountCapabilities?.(); this.unmount?.(); this.unmountCapabilities = undefined; this.unmount = undefined })
    const retired = await Promise.allSettled([...this.readers, ...(this.continuityReaders ?? [])].map(reader => reader.dispose()).concat([...this.children].map(child => child.dispose()), [...this.pendingViewCleanup]))
    for (const result of retired) if (result.status === 'rejected') failures.push(result.reason)
    this.readers.clear(); this.continuityReaders?.clear(); this.children.clear(); this.readerProjects.clear()
    // Native Provider scopes must retire while dictionaries and adapters still exist.
    // Cordis root effects otherwise dispose concurrently and locale refresh can see
    // a removed Session before its tracked Input binding cleanup has settled.
    await close(() => this.product.controller.dispose())
    await close(() => this.drafts.dispose())
    await close(() => this.sessions.dispose())
    await close(() => this.readSessions.dispose())
    await close(() => this.readerContext.fiber.dispose())
    await close(() => this.product.dispose())
    await close(() => this.remote.dispose())
    await close(() => this.ctx.fiber.dispose())
    if (failures.length > 0) throw new AggregateError(failures, 'Projects full client cleanup failed')
  }
}
