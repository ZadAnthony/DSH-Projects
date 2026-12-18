/** Native pane seats, live/reader roots, and recorded/subagent aside views for FullProjectClientDomain. */
import type { Context } from '@deepseek-ai/cordis'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { conversationPhase } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionBinding, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { PropsRuntime, PropsRenderSlots, PropsRenderFactories, PropsLocale, SessionProviderComponent, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ProjectDetail } from '../../public-types.ts'
import type { NativeProjectSource } from '../../shared/source-types.ts'
import type { ProjectPanelReference } from '../../client/controller.ts'
import type { ProjectInteractionSubmission } from './remote-shim.ts'
import { ProjectReadDomain, type ProjectFileBinding } from './read/index.tsx'
import { ProjectSubagentDomain } from './subagent/index.tsx'
import type { ProjectsTranslate } from '../../client/ui/copy.ts'
import { ProjectReplyLinksHost, useProjectReplyLinksNavigation, type ProjectReplyLinksNavigation } from '../../client/ProjectReplySessionLinks.tsx'
import { ErrorState, IconAction, IconCloseOutlineRegular, LoadingState, Tooltip } from '../../client/ui/index.ts'
import { ProjectMainWelcomeContext } from './ProjectMainWelcome.tsx'
import {
  MainContinuityPrefix,
  ProjectContinuityPrefixContext,
  resolvePriorMainCarriers,
  type ProjectContinuityPrefix,
} from './ProjectContinuityPrefix.tsx'
import { coordinateFocusKey, painted, type Focus, type ProjectChildAside, type ProjectConversationIdentity } from './full-domain-asides.ts'
import type { FullProjectClientDomain } from './full-domain.tsx'

interface RenderBridge {
  readonly Provider: SessionProviderComponent
  native(focus: Focus, visible?: boolean, identity?: ProjectConversationIdentity): ReactNode
  model(): ReactNode
}

const RenderContext = createContext<RenderBridge | undefined>(undefined)
const ProjectPresetDockContext = createContext<ReactNode>(null)
const noopSubscribe = () => () => {}
const getUndefined = (): undefined => undefined

export function ProjectPresetDock() {
  return useContext(ProjectPresetDockContext)
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'projects.native.conversation': { kind: 'single'; scope: 'session'; owner: { readonly focus?: Focus; readonly visible?: boolean; readonly identity?: ProjectConversationIdentity } }
    'projects.native.model': { kind: 'single'; scope: 'session' }
    'projects.native.session.actions': { kind: 'list'; scope: 'session' }
    'projects.native.session.panel.activity.icon': { kind: 'keyed'; scope: 'session'; inline: true }
    'projects.native.preset': { kind: 'single'; scope: 'session-maybe' }
  }
}

/** The original header/content own their declarations. Reuse only these native leaves. */
export function installProjectNativePaneSeats(ctx: Context): void {
  const mirrorSources: readonly (readonly [string, readonly (readonly [string, ReadonlySet<string> | undefined])[]])[] = [
    ['projects.native.session.actions', [
      ['conversation.session.header.actions', new Set(['agent-preset', 'subagent-catalog', 'job-list'])],
      ['conversation.session.header.utilities', new Set(['session-panel'])],
    ]],
    ['projects.native.session.panel.activity.icon', [
      ['conversation.session.panel.activity.icon', undefined],
    ]],
    ['projects.native.preset', [
      ['conversation.hero.agentPreset', undefined],
    ]],
  ]
  for (const [target, sources] of mirrorSources) ctx.slots.inject(target as never, () => {
    const installed = new Map<StoredEntry, () => void>()
    const update = () => {
      const entries = sources.flatMap(([source, ids]) => ctx.slots.entriesOfSlot(source as never).filter(entry => ids === undefined || entry.options.id !== undefined && ids.has(entry.options.id)))
      for (const [entry, close] of installed) if (!entries.includes(entry)) { close(); installed.delete(entry) }
      for (const entry of entries) if (!installed.has(entry)) {
        const hasActivityIcon = entry.children?.['conversation.session.panel.activity.icon'] !== undefined
        const Native = entry.component as ComponentType<Record<string, unknown>>
        const component = hasActivityIcon
          ? ({ renderSlot, ...props }: Record<string, unknown> & PropsRenderSlots<'projects.native.session.panel.activity.icon'>) => <Native {...props}
            renderSlot={((key: string, owner: object, options?: object) => {
              if (key !== 'conversation.session.panel.activity.icon') throw new Error(`Unexpected native session-panel child ${key}`)
              return renderSlot('projects.native.session.panel.activity.icon', owner as never, options as never)
            })} />
          : entry.component
        installed.set(entry, ctx.slots.register({
          ...entry.options, name: target, inject: entry.inject, locale: entry.locale, store: entry.store, select: entry.select,
          ...(hasActivityIcon ? { children: { 'projects.native.session.panel.activity.icon': { kind: 'keyed', scope: 'session', inline: true } } } : {}),
        } as never, component as never))
      }
    }
    update()
    const stops = sources.map(([source]) => ctx.slots.subscribe(source as never, update))
    return () => { for (const stop of stops) stop(); for (const close of installed.values()) close(); installed.clear() }
  })
}

export function ProductRoot({ renderSlot, SessionProvider, domain, t }: PropsRuntime<'root'> & PropsLocale<'projects'> & PropsRenderSlots<'main' | 'shell.overlay' | 'projects.native.conversation' | 'projects.native.model'> & { readonly domain: FullProjectClientDomain }) {
  const navigationFailure = useSyncExternalStore(domain.navigationFailure.subscribe, domain.navigationFailure.getSnapshot)
  const submissionFailure = useSyncExternalStore(domain.submissionFailure.subscribe, domain.submissionFailure.getSnapshot)
  const bridge = useMemo<RenderBridge>(() => ({ Provider: SessionProvider,
    native: (focus, visible, identity) => renderSlot('projects.native.conversation', { focus, visible, identity }),
    model: () => renderSlot('projects.native.model', {}),
  }), [SessionProvider, renderSlot])
  return <ProjectReplyLinksHost><RenderContext.Provider value={bridge}><div className="dsh-projects-native-domain">
    {navigationFailure !== undefined && <ErrorState inline title={t('wholeRead.navigation.failed')} description={t('wholeRead.navigation.recovery')} diagnostic={{ label: t('wholeRead.navigation.failed'), content: navigationFailure }}>
      <IconAction aria-label={t('wholeRead.navigation.dismiss')} title={t('wholeRead.navigation.dismiss')} icon={<IconCloseOutlineRegular />} onClick={() => domain.navigationFailure.set(undefined)} />
    </ErrorState>}
    {submissionFailure !== undefined && <ErrorState inline title={t('wholeRead.submission.failed')} description={t('wholeRead.submission.recovery')}>
      <p>{t('wholeRead.submission.retained')}</p>
      <SubmissionContent value={submissionFailure} translate={t} />
      <IconAction aria-label={t('wholeRead.navigation.dismiss')} title={t('wholeRead.navigation.dismiss')} icon={<IconCloseOutlineRegular />} onClick={() => domain.submissionFailure.set(undefined)} />
    </ErrorState>}
    {renderSlot('main', {}, { entryKey: 'projects' })}{renderSlot('shell.overlay', {})}<SubagentAsides domain={domain} translate={t} /><RecordedAside domain={domain} translate={t} />
  </div></RenderContext.Provider></ProjectReplyLinksHost>
}

export function SubmissionContent({ value: { item, response }, translate: t }: { readonly value: Extract<ProjectInteractionSubmission, { status: 'failed' }>; readonly translate: ProjectsTranslate }) {
  if (response.kind === 'approval') return <p>{t('wholeRead.submission.approval')}：{t(`wholeRead.submission.outcome.${response.outcome}`)}</p>
  if (response.kind !== 'question' || item.kind !== 'question') return null
  return <dl>{response.answer.answers.map((answer, index) => {
    const question = item.questions.find(question => question.id === answer.id)
    return question === undefined ? null : <div key={index}><dt>{question.question}</dt><dd>{answer.selected.map((selection, index) => <p key={index}>{selection}</p>)}{answer.custom !== undefined && <p className="projects-ui__submission-custom">{answer.custom}</p>}</dd></div>
  })}</dl>
}

export function LivePane({ panel, focus, visible = true, projectName }: { readonly panel: ProjectPanelReference; readonly focus: Focus; readonly visible?: boolean; readonly projectName?: string }) {
  const bridge = useContext(RenderContext)
  if (bridge === undefined) throw new Error('Project conversation rendered outside its private renderer')
  const Provider = bridge.Provider
  const currentProjectName = projectName !== undefined ? projectName : panel.detail.project.name
  return <Provider session={panel.reference}>{bridge.native(focus, visible, {
    projectName: currentProjectName,
    role: panel.session.role,
    projectId: panel.detail.project.id,
    logicalSessionId: panel.session.id,
    detail: panel.detail,
  })}</Provider>
}

export function LiveModel({ panel }: { readonly panel: ProjectPanelReference }) {
  const bridge = useContext(RenderContext)
  if (bridge === undefined) throw new Error('Project model rendered outside its private renderer')
  const Provider = bridge.Provider
  return <Provider session={panel.reference}>{bridge.model()}</Provider>
}

export function ReadModel({ reference, translate }: { readonly reference: SessionReference; readonly translate: ProjectsTranslate }) {
  const source = reference.binding.session.projections.faceOf('modelSelection')
  const value = useSyncExternalStore(source.subscribe, source.getSnapshot) as { next?: { provider: string; model: string } | null; lastUsed?: { provider: string; model: string } | null } | undefined
  const selection = value?.next ?? value?.lastUsed
  return <p role="status">{selection === undefined || selection === null ? translate('p5.model.originalSelectionUnavailable') : translate('p5.model.readOnlySelection', { provider: selection.provider, model: selection.model })}</p>
}

export function NativePane({ domain, sessionId, useSession, useConversation, renderFactorySlot, renderSlot, focus, visible = true, identity, t }: PropsRuntime<'projects.native.conversation'> & PropsLocale<'projects'> & PropsRenderFactories & PropsRenderSlots<'projects.native.session.actions' | 'projects.native.preset'> & { readonly domain: FullProjectClientDomain }) {
  const snapshot = useSession(value => value)
  const conversation = useConversation(value => value)
  const [failure, setFailure] = useState<string>()
  const sourceRequest = useSyncExternalStore(domain.sourceFocus.subscribe, domain.sourceFocus.getSnapshot)
  const binding = domain.sessions.binding(sessionId)
  useLayoutEffect(() => visible && binding !== undefined ? domain.retainNativePresetPane(binding) : undefined, [domain, binding, visible])
  const coordinate = focus === undefined ? undefined : coordinateFocusKey(sessionId, focus)
  const latestCoordinate = useRef(coordinate); latestCoordinate.current = coordinate
  const focusAttempt = useRef<AbortController | undefined>(undefined)
  // Abort at the visibility commit; starting focus stays passive so child Chat can register first.
  useLayoutEffect(() => () => { focusAttempt.current?.abort() }, [visible])
  useEffect(() => {
    if (!visible) return
    const original = sourceRequest?.source.hostSessionId === sessionId && !domain.focusedSourceIntents.has(sourceRequest) ? sourceRequest : undefined
    const sourceNavigationDone = sourceRequest !== undefined && domain.focusedSourceIntents.has(sourceRequest) && sourceRequest.coordinate === coordinate
    if (original === undefined && (focus === undefined || coordinate === undefined || domain.focusedCoordinateIntents.has(coordinate) || sourceNavigationDone)) return
    const abort = new AbortController()
    focusAttempt.current = abort
    const current = () => !abort.signal.aborted && focusAttempt.current === abort && latestCoordinate.current === coordinate && domain.sourceFocus.getSnapshot() === sourceRequest
    let action: Promise<void>
    if (original !== undefined) {
      action = domain.focusSource(original.detail, original.source, domain.focusOwner, abort.signal, domain.sessions.binding(sessionId))
    } else if (focus !== undefined) {
      action = domain.focusCoordinate(sessionId, focus, abort.signal)
    } else {
      return
    }
    void action.then(() => {
      if (!current()) return
      if (original !== undefined) domain.focusedSourceIntents.add(original)
      if (original === undefined && coordinate !== undefined) domain.focusedCoordinateIntents.add(coordinate)
      setFailure(undefined)
    }, error => { if (current()) setFailure(error instanceof Error ? error.message : String(error)) })
    return () => { abort.abort(); if (focusAttempt.current === abort) focusAttempt.current = undefined }
  }, [domain, sessionId, coordinate, sourceRequest, visible])
  const projectDetailStore = domain.product?.actions?.hooks?.projectDetail
  const liveDetail = useSyncExternalStore(
    projectDetailStore?.subscribe ?? noopSubscribe,
    projectDetailStore?.getSnapshot ?? getUndefined,
  )
  const detail = identity?.projectId !== undefined && liveDetail?.project.id === identity.projectId
    ? liveDetail
    : identity?.detail
  const priorCarriers = useMemo(
    () => identity?.role === 'main'
      ? resolvePriorMainCarriers(detail, sessionId, identity.logicalSessionId)
      : [],
    [identity?.role, identity?.logicalSessionId, detail, sessionId],
  )
  const hasPriorCarriers = identity?.role === 'main' && priorCarriers.length > 0
  const continuityScopeKey = `${identity?.projectId ?? ''}:${sessionId}`
  const [visiblePriorState, setVisiblePriorState] = useState<{ readonly scopeKey: string; readonly count: number }>(
    () => ({ scopeKey: continuityScopeKey, count: 1 }),
  )
  const visiblePriorCount = visiblePriorState.scopeKey === continuityScopeKey ? visiblePriorState.count : 1
  const loadEarlierCarrier = useCallback(() => {
    setVisiblePriorState(current => ({
      scopeKey: continuityScopeKey,
      count: (current.scopeKey === continuityScopeKey ? current.count : 1) + 1,
    }))
  }, [continuityScopeKey])
  const continuityPrefix = useMemo<ProjectContinuityPrefix | undefined>(() => {
    if (!hasPriorCarriers || detail === undefined) return undefined
    return {
      render: ({ loadOlderLabel, preparePrepend, reconcilePrefix }) => (
        <MainContinuityPrefix
          domain={domain}
          detail={detail}
          priorCarriers={priorCarriers}
          visibleCount={visiblePriorCount}
          onLoadEarlierCarrier={loadEarlierCarrier}
          loadOlderLabel={loadOlderLabel}
          preparePrepend={preparePrepend}
          reconcilePrefix={reconcilePrefix}
          translate={t}
        />
      ),
    }
  }, [hasPriorCarriers, domain, detail, priorCarriers, visiblePriorCount, loadEarlierCarrier, t])

  const phase = hasPriorCarriers ? 'active'
    : snapshot.openState === 'loading' && snapshot.blank ? 'settling'
    : conversation.activeTargets.size === 0 && snapshot.blank && !snapshot.running ? 'hero' : 'active'
  const welcome = !hasPriorCarriers && identity?.role === 'main' && phase === 'hero' && conversationPhase(snapshot, conversation) === 'blank'
    ? { projectName: identity.projectName, description: t('p5.mainWelcome.description') } : undefined
  const preset = visible && welcome === undefined && phase === 'hero' && conversationPhase(snapshot, conversation) === 'blank'
    ? <div className="projects-ui__preset-seat" data-project-preset-seat={sessionId}>{renderSlot('projects.native.preset', {})}</div> : null
  return <ProjectMainWelcomeContext.Provider value={welcome}><ProjectContinuityPrefixContext.Provider value={continuityPrefix}><ProjectPresetDockContext.Provider value={preset}>
    {failure !== undefined && <ErrorState inline title={t('whole.stock.reading.failed')} description={t('wholeRead.navigation.recovery')} diagnostic={{ label: t('whole.stock.reading.failed'), content: failure }} />}
    {visible && welcome === undefined && <div className="projects-ui__native-actions" data-project-native-actions={sessionId}>{renderSlot('projects.native.session.actions', {})}</div>}
    {renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero: welcome !== undefined, onWorkspaceSelected: async () => {} })}
  </ProjectPresetDockContext.Provider></ProjectContinuityPrefixContext.Provider></ProjectMainWelcomeContext.Provider>
}

export function ReaderPane({ domain, detail, binding, source, focus, visible = true, translate }: { readonly translate: ProjectsTranslate; readonly domain: FullProjectClientDomain; readonly detail: ProjectDetail; readonly binding: ProjectFileBinding; readonly source?: NativeProjectSource; readonly focus?: Focus; readonly visible?: boolean }) {
  const element = useRef<HTMLDivElement>(null)
  const navigation = useProjectReplyLinksNavigation()
  const latestNavigation = useRef(navigation); latestNavigation.current = navigation
  const generation = useMemo(() => ({}), [domain, binding.projectId, binding.sessionId, binding.hostSessionId, binding.sessionCreatedAt])
  const [failureState, setFailure] = useState<{ scope: object; message: string }>()
  const [mountedState, setMounted] = useState<{ reader: ProjectReadDomain; reference: SessionReference; generation: object }>()
  const mounted = mountedState?.generation === generation ? mountedState : undefined
  const sourceRequest = useSyncExternalStore(domain.sourceFocus.subscribe, domain.sourceFocus.getSnapshot)
  const coordinate = mounted === undefined || focus === undefined ? undefined : coordinateFocusKey(mounted.reference.sessionId, focus)
  const intent = sourceRequest?.source.hostSessionId === binding.hostSessionId ? sourceRequest : undefined
  const activeIntent = intent !== undefined && !domain.focusedSourceIntents.has(intent) ? intent : undefined
  const request = useMemo(() => ({}), [generation, source, intent, coordinate])
  const [verification, setVerification] = useState<{ request: object; ready: boolean }>()
  const verified = verification?.ready === true ? verification.request : undefined
  const presentedFocus = useRef<object | undefined>(undefined)
  const original = source ?? activeIntent?.source
  const sourceNavigationDone = intent !== undefined && domain.focusedSourceIntents.has(intent) && intent.coordinate === coordinate
  const needsFocus = original !== undefined || coordinate !== undefined && !domain.focusedCoordinateIntents.has(coordinate) && !sourceNavigationDone
  const failure = failureState?.scope === generation || failureState?.scope === request ? failureState.message : undefined
  const bodyReady = visible && mounted !== undefined && failure === undefined && (!(needsFocus || verification?.request === request) || verified === request)
  const latestCoordinate = useRef(coordinate); latestCoordinate.current = coordinate
  const focusAttempt = useRef<AbortController | undefined>(undefined)
  const focusedExplicitSource = useRef<{ readonly source: NativeProjectSource; readonly binding: SessionBinding } | undefined>(undefined)
  useLayoutEffect(() => () => { focusAttempt.current?.abort() }, [visible])
  useEffect(() => {
    const abort = new AbortController()
    setFailure(undefined)
    let reader: ProjectReadDomain | undefined
    let release: (() => void) | undefined
    const start = async () => {
      const replySessionNavigation: ProjectReplyLinksNavigation = {
        projectId: binding.projectId,
        onOpen: async target => {
          const current = latestNavigation.current
          if (abort.signal.aborted || current?.projectId !== binding.projectId) throw new DOMException('Project Reader navigation was replaced', 'AbortError')
          await current.onOpen(target)
        },
      }
      reader = await ProjectReadDomain.create({ remote: domain.options.remote, connection: domain.options.connection, host: domain.options.host,
        fileReader: domain.fileReader, externalFiles: domain.options.externalFiles, language: domain.ctx.locale.getSnapshot().active, changedFiles: domain.changedFileReads, selectedTools: domain.readOnlyToolViews(),
        replySessionNavigation,
        renderCommunicationMessage: props => domain.product.renderCommunicationMessage(props) })
      if (abort.signal.aborted) { await reader.dispose(); return }
      reader.adopt(detail)
      const reference = reader.selectCarrier(binding)
      await reference.ready
      domain.installReadToolViews(reader.ctx, reference.binding)
      if (abort.signal.aborted || element.current === null) { await reader.dispose(); return }
      await painted(abort.signal)
      release = await reader.mount(element.current)
      if (abort.signal.aborted) { release(); await reader.dispose(); return }
      domain.readers.add(reader); domain.readerProjects.set(reader, detail.project.id)
      setMounted({ reader, reference, generation })
    }
    void start().catch(error => { if (!abort.signal.aborted) setFailure({ scope: generation, message: error instanceof Error ? error.message : String(error) }) })
    return () => { abort.abort(); setMounted(undefined); if (reader !== undefined) domain.retireView(reader, release) }
  }, [generation])
  useEffect(() => {
    if (mounted === undefined || !visible) return
    if (source !== undefined && focusedExplicitSource.current?.source === source && focusedExplicitSource.current.binding === mounted.reference.binding) return
    if (!needsFocus) {
      if (source === undefined && focus === undefined && activeIntent === undefined && verified !== request) {
        mounted.reader.focusOwner?.cancel()
        presentedFocus.current = undefined
        setVerification(undefined)
      }
      return
    }
    const abort = new AbortController()
    focusAttempt.current = abort
    setFailure(undefined); setVerification({ request, ready: false })
    const originalDetail = source === undefined && sourceRequest !== undefined && sourceRequest.source === original ? sourceRequest.detail : detail
    let action: Promise<void>
    if (original !== undefined) {
      action = domain.focusSource(originalDetail, original, mounted.reader.focusOwner, abort.signal, mounted.reference.binding)
    } else if (focus !== undefined) {
      action = domain.focusCoordinate(mounted.reference.sessionId, focus, abort.signal, mounted.reader.focusOwner, mounted.reference.binding)
    } else {
      return
    }
    const current = () => !abort.signal.aborted && focusAttempt.current === abort && latestCoordinate.current === coordinate && domain.sourceFocus.getSnapshot() === sourceRequest
    void action.then(() => {
      if (!current()) return
      if (source !== undefined) focusedExplicitSource.current = { source, binding: mounted.reference.binding }
      else if (original !== undefined && sourceRequest !== undefined) domain.focusedSourceIntents.add(sourceRequest)
      if (original === undefined && coordinate !== undefined) domain.focusedCoordinateIntents.add(coordinate)
      setFailure(undefined); setVerification({ request, ready: true })
    }, error => { if (current()) setFailure({ scope: request, message: error instanceof Error ? error.message : String(error) }) })
    return () => { abort.abort(); if (focusAttempt.current === abort) focusAttempt.current = undefined }
  }, [domain, mounted, source, sourceRequest, coordinate, visible, request])
  useLayoutEffect(() => {
    const root = element.current
    if (root === null) return
    // Exact focus needs connected native DOM, but unverified Chat must remain
    // unavailable to both sighted users and keyboard/accessibility navigation.
    root.inert = !bodyReady
    if (!bodyReady || verified !== request || presentedFocus.current === request) return
    presentedFocus.current = request
    root.querySelector<HTMLElement>('[data-project-source-focused]')?.focus({ preventScroll: true })
  }, [bodyReady, verified, request])
  const bodyClassName = bodyReady
    ? 'projects-ui__stock-pane-body'
    : 'projects-ui__stock-pane-body projects-ui__stock-pane-body--pending'
  return <div className="projects-ui__stock-pane"><p className="projects-ui__stock-readonly" role="status">{translate('p5.reading.originalReadOnly')}</p>
    {failure !== undefined ? <ErrorState title={translate('whole.stock.reading.failed')} description={translate('wholeRead.navigation.recovery')} diagnostic={{ label: translate('whole.stock.reading.failed'), content: failure }} />
      : !bodyReady ? <LoadingState label={translate('whole.stock.reading.loading')} rows={3} /> : null}
    <div ref={element} className={bodyClassName} hidden={failure !== undefined} aria-hidden={!bodyReady} />
  </div>
}

export function RecordedAside({ domain, translate }: { readonly domain: FullProjectClientDomain; readonly translate: ProjectsTranslate }) {
  const record = useSyncExternalStore(domain.recordedAside.subscribe, domain.recordedAside.getSnapshot)
  if (record === undefined) return null
  const title = record.binding.sessionTitle ?? record.binding.hostSessionId
  return <aside aria-label={translate('p5.reading.recordedAria')} className="projects-ui__stock-aside projects-ui__stock-aside--recorded">
    <header className="projects-ui__stock-head"><Tooltip label={title}><span className="projects-ui__stock-title">{title}</span></Tooltip>
      <IconAction aria-label={translate('p5.reading.closeOriginal')} title={translate('p5.reading.closeOriginal')}
        icon={<IconCloseOutlineRegular />} onClick={() => { domain.closeRecordedAside(record) }} />
    </header>
    <div className="projects-ui__stock-pane-body"><ReaderPane translate={translate} domain={domain} detail={record.detail} binding={record.binding} /></div>
  </aside>
}

export function ChildAsidePane({ domain, entry, translate }: { readonly domain: FullProjectClientDomain; readonly entry: ProjectChildAside; readonly translate: ProjectsTranslate }) {
  const element = useRef<HTMLDivElement>(null)
  const [failure, setFailure] = useState<string>()
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    let live = true
    let child: ProjectSubagentDomain | undefined
    let release: (() => void) | undefined
    const start = async () => {
      child = await ProjectSubagentDomain.create({ ...entry, remote: domain.options.remote,
        hostNotifications: domain.remote.hostNotifications,
        connection: domain.options.connection, host: domain.options.host, fileReader: domain.fileReader,
        language: domain.ctx.locale.getSnapshot().active, isRootCurrent: proof => domain.sessions.isCurrent(proof),
        presentedFiles: domain.presentedFiles, changedFiles: { ...domain.changedFileReads, openFile: (id, path, settings) => domain.openPresentedFile(id, path, settings) },
        onOpenSession: target => domain.openNativeSession(target), onOpenAside: address => domain.openSubagentAside(address),
        renderCommunicationMessage: props => domain.product.renderCommunicationMessage(props) })
      if (!live || element.current === null) { await child.dispose(); return }
      domain.installReadToolViews(child.ctx, child.reference.binding)
      await painted()
      if (!live || element.current === null) { await child.dispose(); return }
      release = await child.mount(element.current)
      domain.children.add(child)
      if (live) setMounted(true)
    }
    void start().catch(error => { if (live) setFailure(error instanceof Error ? error.message : String(error)) })
    return () => { live = false; if (child !== undefined) domain.retireView(child, release) }
  }, [domain, entry.key])
  return <div className="projects-ui__stock-pane">
    {failure !== undefined ? <ErrorState title={translate('whole.stock.reading.failed')} description={translate('wholeRead.navigation.recovery')} diagnostic={{ label: translate('whole.stock.reading.failed'), content: failure }} />
      : !mounted ? <LoadingState label={translate('whole.stock.reading.loading')} rows={3} /> : null}
    <div ref={element} className="projects-ui__stock-pane-body" />
  </div>
}

export function SubagentAsides({ domain, translate }: { readonly domain: FullProjectClientDomain; readonly translate: ProjectsTranslate }) {
  const entries = useSyncExternalStore(domain.childAsides.subscribe, domain.childAsides.getSnapshot)
  const selected = useSyncExternalStore(domain.selectedChild.subscribe, domain.selectedChild.getSnapshot)
  return <>{entries.map(entry => {
    const modeLabel = translate(entry.address.mode === 'continuable'
      ? 'p5.reading.continuable'
      : entry.address.mode === 'one-shot'
        ? 'p5.reading.oneShot'
        : 'p5.reading.unknownMode')
    const title = `${entry.address.childSessionId} · ${modeLabel}`
    return <aside key={entry.key} aria-label={translate('p5.reading.subagentAria')} hidden={selected !== entry.key}
      className="projects-ui__stock-aside projects-ui__stock-aside--child">
      <header className="projects-ui__stock-head"><Tooltip label={title}><span className="projects-ui__stock-title">{title}</span></Tooltip>
        <IconAction aria-label={translate('p5.reading.closeChild')} title={translate('p5.reading.closeChild')}
          icon={<IconCloseOutlineRegular />} onClick={() => { domain.closeSubagentAside(entry.key) }} />
      </header>
      <div className="projects-ui__stock-pane-body"><ChildAsidePane domain={domain} entry={entry} translate={translate} /></div>
    </aside>
  })}</>
}
