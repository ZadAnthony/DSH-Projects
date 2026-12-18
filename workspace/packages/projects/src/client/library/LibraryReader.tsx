import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { NativeProjectSource } from '../../shared/source-types.ts'
import type { LibraryOpenResult, LibraryTarget } from '../../library/library-contract.ts'
import { RefreshButton } from '../WorkflowControls.tsx'
import type { ReadingScrollPosition } from '../workflow-reading.ts'
import { isMarkdownFile, TextReadingControls } from '../TextReading.tsx'
import { useReadingScrollPosition } from '../useReadingScrollPosition.ts'
import {
  Button,
  ErrorState,
  IconChevronLeftOutlineRegular,
  IconInfoOutlineRegular,
  LoadingState,
  projectCopy,
  Tag,
  Tooltip,
  type ProjectsTranslate,
} from '../ui/index.ts'
import {
  childSelection,
  libraryErrorMessage,
  ownershipLabel,
  parentSelection,
  previewText,
  sameLocation,
  selectionKey,
  targetLocation,
  type LibrarySelection,
} from './library-helpers.ts'
import { LibraryPreviewContent, ReadTimestamp } from './LibraryPreviewContent.tsx'

export interface LibraryReaderProps {
  readonly translate?: ProjectsTranslate
  readonly selection: LibrarySelection
  readonly value?: LibraryOpenResult
  readonly loading?: boolean
  readonly error?: string
  readonly onReload: () => void
  readonly onBack: () => void
  readonly backLabel?: string
  readonly onOpenOriginal?: (target: LibraryTarget) => Promise<void>
  readonly onRead?: (selection: LibrarySelection, opener?: HTMLElement) => void
  readonly onOpenSource?: (source: NativeProjectSource, opener?: HTMLElement) => void
  readonly initialFocusSource?: NativeProjectSource
  readonly footer?: ReactNode
  readonly initialScrollTop?: number
  readonly initialOuterScrollTop?: number | undefined
  readonly initialPresentation?: ReadingScrollPosition['presentation']
  readonly onReadingScroll?: (scrollTop: number) => void
  readonly onReadingPosition?: (position: ReadingScrollPosition) => void
}

/** 阅读正文先于位置和来源；受控结果仅表示当次读取，不推断作者或负责会话。 */
export function LibraryReader({
  selection,
  value,
  loading = false,
  error,
  onReload,
  onBack,
  backLabel,
  onOpenOriginal,
  onRead,
  onOpenSource,
  initialFocusSource,
  footer,
  initialScrollTop = 0,
  initialOuterScrollTop = 0,
  initialPresentation,
  onReadingScroll,
  onReadingPosition,
  translate,
}: LibraryReaderProps): ReactNode {
  const copy = projectCopy(translate)
  const returnLabel = backLabel ?? copy('p3.library.back')
  const identity = selectionKey(selection)
  const bodyElement = useRef<HTMLDivElement | null>(null)
  const readerElement = useRef<HTMLElement | null>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const sourceButton = useRef<HTMLButtonElement>(null)
  const sourceDetails = useRef<HTMLDetailsElement>(null)
  const [originalError, setOriginalError] = useState<string>()
  const actionEpoch = useRef(0)

  useLayoutEffect(() => {
    if (initialFocusSource !== undefined && sourceDetails.current !== null) sourceDetails.current.open = true
    const target = sourceButton.current ?? backButton.current
    target?.focus({ preventScroll: true })
  }, [identity, initialFocusSource])

  useEffect(() => {
    setOriginalError(undefined)
    return () => {
      actionEpoch.current++
    }
  }, [identity])

  // 重读等待与失败均不继续展示上次正文；位置不一致的结果也不能冒充本文件。
  const current = value !== undefined && sameLocation(value.location, selection.location) ? value : undefined
  const ready = !loading && error === undefined ? current : undefined
  const markdown =
    ready?.status === 'file' &&
    isMarkdownFile(ready.absolutePath, ready.mediaType) &&
    previewText(ready.base64, ready.mediaType, ready.absolutePath) !== undefined
  // owner 返回的不可用结果仍正常展示，但失败页收缩不代表新的正文阅读位置。
  const positionReady = ready?.status === 'unavailable' ? undefined : ready

  const { view, rememberPosition, changeView } = useReadingScrollPosition({
    identity,
    initialPageKey: 'single' as const,
    pageKey: 'single' as const,
    readyContent: positionReady,
    markdown,
    canChangeView: markdown,
    initialScrollTop,
    initialOuterScrollTop,
    initialPresentation,
    readerRef: readerElement,
    bodyRef: bodyElement,
    onRestored: (_pageKey, restoredPosition) => {
      onReadingPosition?.(restoredPosition)
    },
    onPositionChange: (_pageKey, nextPosition, bodyScrolled) => {
      onReadingPosition?.(nextPosition)
      if (bodyScrolled) onReadingScroll?.(nextPosition.scrollTop)
    },
  })

  const target = current?.target ?? (selection.location.kind === 'reference' && selection.location.relativePath ? undefined : selection.entry?.target)
  const parent = parentSelection(selection, copy)
  const original = async (): Promise<void> => {
    if (target === undefined || onOpenOriginal === undefined) return
    const version = ++actionEpoch.current
    setOriginalError(undefined)
    try {
      await onOpenOriginal(target)
    } catch (caught) {
      if (version === actionEpoch.current) setOriginalError(libraryErrorMessage(caught))
    }
  }

  return (
    <section
      ref={readerElement}
      className="projects-library-reader"
      aria-label={copy('p3.library.readNamed', { name: selection.name })}
      aria-busy={loading}
      onScroll={event => {
        if (event.target === event.currentTarget) rememberPosition()
      }}
    >
      <header className="projects-library-readingheader">
        <Button
          ref={backButton}
          className="projects-library-back"
          variant="ghost"
          size="sm"
          type="button"
          icon={<IconChevronLeftOutlineRegular size={16} />}
          onClick={onBack}
        >
          {returnLabel}
        </Button>
        <h2>{selection.name}</h2>
        <div className="projects-library-heading">
          <small>
            {selection.location.kind === 'project-file'
              ? copy('p3.library.projectFile')
              : selection.entry === undefined
                ? copy('p3.library.explicitReference')
                : ownershipLabel(selection.entry, copy)}
            {ready?.status === 'file' || ready?.status === 'directory' ? (
              <>
                {' '}
                · <ReadTimestamp value={ready.readAt} copy={copy} /> {copy('p3.library.readAtSuffix')}
              </>
            ) : ready?.status === 'unavailable' || error !== undefined ? (
              ` · ${copy('p3.library.readFailedStatus')}`
            ) : (
              ''
            )}
          </small>
          <div className="projects-library-actions">
            {parent !== undefined && onRead !== undefined && (
              <Button variant="ghost" size="sm" type="button" onClick={event => onRead(parent, event.currentTarget)}>
                {copy('p3.library.parentDirectory')}
              </Button>
            )}
            {target !== undefined && target.kind !== 'url' && onOpenOriginal !== undefined && (
              <Button variant="outline" size="sm" type="button" onClick={() => { void original() }}>
                {copy('p3.library.openOriginal')}
              </Button>
            )}
            <RefreshButton
              translate={copy}
              onClick={() => {
                rememberPosition()
                onReload()
              }}
              loading={loading}
              label={copy('p3.library.reread')}
              ariaLabel={copy('p3.library.rereadFile')}
            />
          </div>
        </div>
        {originalError !== undefined && (
          <ErrorState
            title={copy('p3.library.originalFailed')}
            diagnostic={{ label: copy('p5.panel.errorDetails'), content: originalError }}
            inline
          />
        )}
        {markdown && <TextReadingControls view={view} onChange={changeView} copy={copy} />}
      </header>

      <div
        ref={bodyElement}
        className="projects-library-readingbody"
        tabIndex={0}
        role="region"
        aria-label={copy('p3.library.readNamed', { name: selection.name })}
        onScroll={event => {
          // 等待时清空正文会收缩滚动区；这种归零不能覆盖用户原来的阅读位置。
          event.stopPropagation()
          if (event.target === event.currentTarget) rememberPosition(true)
        }}
      >
        {loading ? (
          <LoadingState label={copy('p3.library.reading')} rows={3} />
        ) : error !== undefined ? (
          <ErrorState
            title={copy('p3.library.readFailed')}
            diagnostic={{ label: copy('p5.panel.errorDetails'), content: error }}
            inline
          >
            <small>{copy('p3.library.failedReadHelp')}</small>
          </ErrorState>
        ) : ready !== undefined ? (
          <LibraryPreviewContent
            value={ready}
            copy={copy}
            view={view}
            onRead={onRead === undefined ? undefined : (name, opener) => onRead(childSelection(selection, name), opener)}
          />
        ) : (
          <p role="status">
            <Tag tone="quiet">{copy('p3.library.notRead')}</Tag>
          </p>
        )}

        <details className="projects-library-readingdetails">
          <summary>{copy('p3.library.readDetails')}</summary>
          <div className="projects-library-detailcontent">
            <code>
              {ready?.status === 'file'
                ? ready.absolutePath
                : target === undefined
                  ? selection.location.kind === 'project-file'
                    ? selection.location.relativePath
                    : copy('p3.library.referenceLocationUnknown')
                  : targetLocation(target)}
            </code>
            {ready?.status === 'file' ? (
              <p>
                {copy('p3.library.fileDetails', { mediaType: ready.mediaType, bytes: ready.byteLength })} ·{' '}
                <ReadTimestamp value={ready.readAt} copy={copy} />
              </p>
            ) : ready?.status === 'directory' ? (
              <p>
                {copy('p3.library.kind.directory')} · <ReadTimestamp value={ready.readAt} copy={copy} />
              </p>
            ) : ready?.status === 'url' ? (
              <p>{copy('p3.library.urlDetails')}</p>
            ) : (
              <p>{copy(loading ? 'p3.library.pendingRead' : 'p3.library.noReadableContent')}</p>
            )}
            {selection.entry?.description && (
              <p>
                <strong>{copy('p3.library.description')}: </strong>
                {selection.entry.description}
              </p>
            )}
            <p>{copy(selection.location.kind === 'project-file' ? 'p3.library.projectOwnership' : 'p3.library.referenceOwnership')}</p>
          </div>
        </details>

        {selection.entry !== undefined && (
          <section className="projects-library-sources" aria-label={copy('p3.library.referenceSources')}>
            <details ref={sourceDetails}>
              <summary>
                {copy('p3.library.sourcesTitle')} ({selection.entry.sources.length})
              </summary>
              <div className="projects-library-detailcontent">
                <Tooltip label={copy('p3.library.sourcesHelp')}>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    aria-label={copy('p3.library.sourcesHelpLabel')}
                    icon={<IconInfoOutlineRegular size={16} />}
                  />
                </Tooltip>
                {selection.entry.sources.map((source, index) => (
                  <div className="projects-library-source" key={index}>
                    <code>
                      {source.hostSessionId} ·{' '}
                      {source.kind === 'native-event'
                        ? `${source.eventType} · ${source.eventSeq}`
                        : source.kind === 'message'
                          ? source.messageId
                          : source.toolCallId}
                    </code>
                    {onOpenSource !== undefined && (
                      <Button
                        ref={source === initialFocusSource ? sourceButton : undefined}
                        variant="outline"
                        size="sm"
                        type="button"
                        onClick={event => onOpenSource(source, event.currentTarget)}
                      >
                        {copy('p3.library.viewSource')}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </details>
            {selection.entry.sourceLimitations?.map(limit => (
              <p className="projects-library-note" key={limit}>
                {limit}
              </p>
            ))}
            {selection.entry.sources.length === 0 && (selection.entry.sourceLimitations?.length ?? 0) === 0 && (
              <p className="projects-library-note">{copy('p3.library.noSource')}</p>
            )}
          </section>
        )}
      </div>

      <footer className="projects-library-readingfooter">
        {footer ?? (
          <Button variant="outline" size="sm" type="button" onClick={onBack}>
            {returnLabel}
          </Button>
        )}
      </footer>
    </section>
  )
}
