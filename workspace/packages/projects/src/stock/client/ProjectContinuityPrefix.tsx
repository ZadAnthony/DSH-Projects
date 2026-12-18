/** Seamless continuous prior-carrier rendering for Main Session across silent carrier switches. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectDetail } from '../../public-types.ts'
import type { ProjectsTranslate } from '../../client/ui/copy.ts'
import { useProjectReplyLinksNavigation, type ProjectReplyLinksNavigation } from '../../client/ProjectReplySessionLinks.tsx'
import { ProjectReadDomain, type ProjectFileBinding } from './read/index.tsx'
import { painted } from './full-domain-asides.ts'
import type { FullProjectClientDomain } from './full-domain.tsx'
import chatCss from './compat/chat/client/chat/ChatView.module.css'

export {
  ProjectContinuityPrefixContext,
  type ProjectContinuityPrefix,
  type ProjectContinuityPrefixRenderProps,
} from './ProjectContinuityContext.ts'

/**
 * Resolve available Main Session carriers strictly preceding the active carrier,
 * ordered chronologically (oldest first, immediately preceding carrier last).
 */
export function resolvePriorMainCarriers(
  detail: ProjectDetail | undefined,
  activeHostSessionId: string,
  logicalSessionId?: string,
): readonly ProjectFileBinding[] {
  if (detail === undefined || detail.project.sourceLifecycle?.kind === 'deleted') return []
  const mainSession = detail.sessions.find(
    row => row.role === 'main' && (logicalSessionId === undefined || row.id === logicalSessionId),
  )
  if (mainSession?.carriers === undefined || mainSession.carriers.length === 0) return []
  const sorted = [...mainSession.carriers].sort((left, right) => left.sequence - right.sequence)
  const activeIndex = sorted.findIndex(carrier => carrier.hostSessionId === activeHostSessionId)
  if (activeIndex <= 0) return []
  const activeSequence = sorted[activeIndex]!.sequence
  const unavailable = new Set(detail.unavailableSources.map(source => source.hostSessionId))
  const result: ProjectFileBinding[] = []
  for (let index = 0; index < activeIndex; index++) {
    const carrier = sorted[index]!
    if (
      carrier.hostSessionId === activeHostSessionId
      || carrier.sequence >= activeSequence
      || carrier.sourceKind !== 'available'
      || carrier.sessionCreatedAt === undefined
      || unavailable.has(carrier.hostSessionId)
    ) continue
    result.push(Object.freeze({
      projectId: detail.project.id,
      sessionId: mainSession.id,
      hostSessionId: carrier.hostSessionId,
      sessionCreatedAt: carrier.sessionCreatedAt,
      role: 'main',
      sessionTitle: mainSession.title,
    }))
  }
  return result
}

interface ContinuityCarrierSegmentProps {
  readonly domain: FullProjectClientDomain
  readonly detail: ProjectDetail
  readonly binding: ProjectFileBinding
  readonly onBeforeLoadOlder: () => void
  readonly onHasMoreChange?: ((hasMore: boolean) => void) | undefined
  readonly onContentCommit: () => void
  readonly translate: ProjectsTranslate
}

function ContinuityCarrierSegment({
  domain, detail, binding, onBeforeLoadOlder, onHasMoreChange, onContentCommit, translate,
}: ContinuityCarrierSegmentProps) {
  const element = useRef<HTMLDivElement>(null)
  const navigation = useProjectReplyLinksNavigation()
  const latestNavigation = useRef(navigation); latestNavigation.current = navigation
  const latestDetail = useRef(detail); latestDetail.current = detail
  const latestBeforeLoadOlder = useRef(onBeforeLoadOlder); latestBeforeLoadOlder.current = onBeforeLoadOlder
  const latestOnHasMoreChange = useRef(onHasMoreChange); latestOnHasMoreChange.current = onHasMoreChange
  const latestOnContentCommit = useRef(onContentCommit); latestOnContentCommit.current = onContentCommit
  const generation = useMemo(
    () => ({}),
    [domain, binding.projectId, binding.sessionId, binding.hostSessionId, binding.sessionCreatedAt],
  )
  const [failureState, setFailure] = useState<{ readonly scope: object; readonly message: string }>()
  const failure = failureState?.scope === generation ? failureState.message : undefined

  useEffect(() => {
    const abort = new AbortController()
    setFailure(undefined)
    let reader: ProjectReadDomain | undefined
    let release: (() => void) | undefined
    const retire = (): void => {
      const currentReader = reader
      const currentRelease = release
      reader = undefined
      release = undefined
      if (currentReader !== undefined) domain.retireView(currentReader, currentRelease)
    }
    const start = async () => {
      const replySessionNavigation: ProjectReplyLinksNavigation = {
        projectId: binding.projectId,
        onOpen: async target => {
          const current = latestNavigation.current
          if (abort.signal.aborted || current?.projectId !== binding.projectId) {
            throw new DOMException('Project continuity reader navigation was replaced', 'AbortError')
          }
          await current.onOpen(target)
        },
      }
      reader = await ProjectReadDomain.create({
        remote: domain.options.remote,
        connection: domain.options.connection,
        host: domain.options.host,
        fileReader: domain.fileReader,
        externalFiles: domain.options.externalFiles,
        language: domain.ctx.locale.getSnapshot().active,
        changedFiles: domain.changedFileReads,
        selectedTools: domain.readOnlyToolViews(),
        replySessionNavigation,
        renderCommunicationMessage: props => domain.product.renderCommunicationMessage(props),
        flowOnly: true,
        onBeforeLoadOlder: () => { latestBeforeLoadOlder.current() },
        onHasMoreChange: hasMore => { latestOnHasMoreChange.current?.(hasMore) },
        onContentCommit: () => { latestOnContentCommit.current() },
      })
      if (abort.signal.aborted) { retire(); return }
      reader.adopt(latestDetail.current)
      const reference = reader.selectCarrier(binding)
      await reference.ready
      if (abort.signal.aborted) { retire(); return }
      domain.installReadToolViews(reader.ctx, reference.binding)
      if (abort.signal.aborted || element.current === null) { retire(); return }
      await painted(abort.signal)
      if (abort.signal.aborted || element.current === null) { retire(); return }
      release = await reader.mount(element.current)
      if (abort.signal.aborted) { retire(); return }
      domain.continuityReaders.add(reader)
      domain.readerProjects.set(reader, binding.projectId)
      latestOnContentCommit.current()
    }
    void start().catch(error => {
      if (abort.signal.aborted) return
      console.error('[dsh-projects] continuity prior carrier failed', binding.hostSessionId, error)
      retire()
      latestOnHasMoreChange.current?.(false)
      setFailure({ scope: generation, message: translate('whole.stock.reading.failed') })
    })
    return () => {
      abort.abort()
      latestOnHasMoreChange.current?.(false)
      retire()
    }
  }, [generation])

  return (
    <div className={chatCss.continuityCarrier} data-project-continuity-carrier={binding.hostSessionId}>
      {failure !== undefined && (
        <div className={chatCss.openError} role="status">{failure}</div>
      )}
      <div ref={element} className={chatCss.continuityMount} hidden={failure !== undefined} />
    </div>
  )
}

export interface MainContinuityPrefixProps {
  readonly domain: FullProjectClientDomain
  readonly detail: ProjectDetail
  readonly priorCarriers: readonly ProjectFileBinding[]
  readonly visibleCount: number
  readonly onLoadEarlierCarrier: () => void
  readonly loadOlderLabel: string
  readonly preparePrepend: () => void
  readonly reconcilePrefix: () => void
  readonly translate: ProjectsTranslate
}

export function MainContinuityPrefix({
  domain, detail, priorCarriers, visibleCount, onLoadEarlierCarrier,
  loadOlderLabel, preparePrepend, reconcilePrefix, translate,
}: MainContinuityPrefixProps) {
  const clampedCount = Math.min(Math.max(1, visibleCount), priorCarriers.length)
  const displayed = priorCarriers.slice(priorCarriers.length - clampedCount)
  const oldestCarrier = displayed[0]
  const oldestKey = oldestCarrier === undefined
    ? ''
    : `${oldestCarrier.projectId}:${oldestCarrier.hostSessionId}:${oldestCarrier.sessionCreatedAt}`
  const [oldestHasMoreState, setOldestHasMoreState] = useState<{ readonly key: string; readonly hasMore: boolean }>({
    key: oldestKey,
    hasMore: false,
  })
  const oldestHasMore = oldestHasMoreState.key === oldestKey ? oldestHasMoreState.hasMore : false
  const handleOldestHasMoreChange = useCallback((hasMore: boolean) => {
    setOldestHasMoreState(current => (
      current.key === oldestKey && current.hasMore === hasMore
        ? current
        : { key: oldestKey, hasMore }
    ))
  }, [oldestKey])

  const hasEarlierCarriers = priorCarriers.length > displayed.length
  const showEarlierCarrierButton = hasEarlierCarriers && !oldestHasMore

  return (
    <div className={chatCss.continuityPrefix} data-project-continuity-prefix="">
      {showEarlierCarrierButton && (
        <div className={chatCss.older} data-project-continuity-load-earlier="">
          <button
            type="button"
            onClick={() => {
              preparePrepend()
              onLoadEarlierCarrier()
            }}
          >
            {loadOlderLabel}
          </button>
        </div>
      )}
      {displayed.map((binding, index) => (
        <ContinuityCarrierSegment
          key={`${binding.projectId}:${binding.hostSessionId}:${binding.sessionCreatedAt}`}
          domain={domain}
          detail={detail}
          binding={binding}
          onBeforeLoadOlder={preparePrepend}
          onHasMoreChange={index === 0 ? handleOldestHasMoreChange : undefined}
          onContentCommit={reconcilePrefix}
          translate={translate}
        />
      ))}
    </div>
  )
}
