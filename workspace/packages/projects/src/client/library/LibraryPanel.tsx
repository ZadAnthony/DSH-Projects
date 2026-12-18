import type { ReactNode } from 'react'

import type { NativeProjectSource } from '../../shared/source-types.ts'
import type { LibraryClientActions, LibraryTarget } from '../../library/library-contract.ts'
import { RefreshButton } from '../WorkflowControls.tsx'
import {
  Button,
  EmptyState,
  ErrorState,
  Feedback,
  FileTypeIcon,
  IconChevronRightOutlineRegular,
  IconInfoOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  ListRow,
  LoadingState,
  Pill,
  projectCopy,
  StateDot,
  Tooltip,
  type ProjectsTranslate,
} from '../ui/index.ts'
import {
  failureLabel,
  ownershipLabel,
  selectionKey,
  targetLocation,
  type LibrarySelection,
} from './library-helpers.ts'
import { LibraryReader, type LibraryReaderProps } from './LibraryReader.tsx'
import { LibraryPreview } from './LibraryPreviewContent.tsx'
import { LibraryAddReferenceForm } from './LibraryAddReferenceForm.tsx'
import { useLibraryController } from './useLibraryController.ts'

export { LibraryPreview, LibraryReader, type LibraryReaderProps, type LibrarySelection }

export interface LibraryPanelProps {
  readonly translate?: ProjectsTranslate
  /** Optional navigation control sharing the Library title row in an embedded surface. */
  readonly headerLeading?: ReactNode
  readonly projectId: string
  readonly sessionId: string
  readonly actions: LibraryClientActions
  readonly pickWorkspaceDirectory?: (() => Promise<string | null>) | undefined
  readonly onOpenOriginal?: (target: LibraryTarget) => Promise<void>
  readonly onOpenSource?: (source: NativeProjectSource, opener?: HTMLElement) => void
  /** 父工作面接管阅读时，由父级调用同一真实 open 动作。 */
  readonly onRead?: (selection: LibrarySelection, opener?: HTMLElement) => void
  /** Defer the initial directory list RPC until the Library tab is active. Defaults to true. */
  readonly active?: boolean
}

/** 切项目/会话在首次提交就更换本地状态，迟到请求不能显示到新项目。 */
export function LibraryPanel(props: LibraryPanelProps): ReactNode {
  return <ProjectLibrary key={`${props.projectId}:${props.sessionId}`} {...props} />
}

export function ProjectLibrary({
  projectId,
  sessionId,
  actions,
  pickWorkspaceDirectory,
  onOpenOriginal,
  onOpenSource,
  onRead,
  translate,
  headerLeading,
  active = true,
}: LibraryPanelProps): ReactNode {
  const copy = projectCopy(translate)
  const ctrl = useLibraryController({ projectId, sessionId, actions, onRead, active, copy })

  if (ctrl.selected !== undefined) {
    const selection = ctrl.selected
    return (
      <LibraryReader
        key={selectionKey(selection)}
        selection={selection}
        value={ctrl.opened}
        loading={ctrl.opening}
        error={ctrl.readError}
        onReload={() => { void ctrl.open(selection) }}
        onBack={ctrl.closeReader}
        onRead={next => { void ctrl.open(next) }}
        onOpenOriginal={onOpenOriginal}
        onOpenSource={onOpenSource}
        translate={translate}
      />
    )
  }

  return (
    <section
      ref={ctrl.listElement}
      tabIndex={-1}
      className="projects-library"
      aria-label={copy('p3.library.title')}
      aria-busy={ctrl.activated && (ctrl.loading || ctrl.busy)}
      onScroll={event => ctrl.onListScroll(event.currentTarget.scrollTop)}
    >
      <header className="projects-library-heading">
        <div className="projects-library-title">
          {headerLeading}
          <h2>{copy('p3.library.title')}</h2>
        </div>
        <div className="projects-library-actions">
          <Tooltip label={copy('p3.library.searchHelp')}>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              aria-label={copy('p3.library.help')}
              icon={<IconInfoOutlineRegular size={16} />}
            />
          </Tooltip>
          <RefreshButton
            translate={copy}
            onClick={() => { void ctrl.refresh() }}
            loading={ctrl.loading}
            ariaLabel={copy('p3.library.refresh')}
          />
        </div>
      </header>

      <div className="projects-library-toolbar">
        <Input
          className="projects-library-search"
          type="search"
          icon={<IconSearchOutlineRegular size={16} />}
          aria-label={copy('p3.library.search')}
          value={ctrl.query}
          onChange={event => ctrl.setQuery(event.target.value)}
          placeholder={copy('p3.library.searchPlaceholder')}
        />
        <div className="projects-library-filters" role="group" aria-label={copy('p3.library.filter')}>
          {(['all', 'project', 'reference'] as const).map(key => (
            <Pill key={key} active={ctrl.filter === key} aria-pressed={ctrl.filter === key} type="button" onClick={() => ctrl.setFilter(key)}>
              {copy(`p3.library.filter.${key}`)}
            </Pill>
          ))}
        </div>
        <small className="projects-library-count" role="status">
          {ctrl.loading ? (
            <StateDot state="ongoing" />
          ) : ctrl.listError !== undefined || ctrl.value === undefined ? (
            copy('wholeRead.library.countUnconfirmed')
          ) : (
            copy(ctrl.incomplete ? 'p3.library.partialCount' : 'p3.library.count', { count: ctrl.count })
          )}
        </small>
      </div>

      <nav
        ref={ctrl.directoryNavigation}
        tabIndex={-1}
        className="projects-library-directory"
        aria-label={[copy('p3.library.directory'), ctrl.directory].filter(Boolean).join(': ')}
      >
        <Button variant="ghost" size="sm" type="button" onClick={() => ctrl.browse('')}>
          {copy('p3.library.projectDirectory')}
        </Button>
        {ctrl.directory !== '' && (
          <>
            <span className="projects-library-directory-name" title={ctrl.directory}>
              / {ctrl.directory}
            </span>
            <Button variant="ghost" size="sm" type="button" onClick={() => ctrl.browse(ctrl.directory.split('/').slice(0, -1).join('/'))}>
              {copy('p3.library.parentDirectory')}
            </Button>
          </>
        )}
        <small>{copy('p3.library.registeredReferences')}</small>
      </nav>

      {ctrl.listError !== undefined && (
        <ErrorState
          title={copy('p3.library.listFailed')}
          diagnostic={{ label: copy('p5.panel.errorDetails'), content: ctrl.listError }}
          retry={() => { void ctrl.refresh() }}
          retryLabel={copy('p3.library.retry')}
        />
      )}

      {ctrl.value !== undefined && (ctrl.loading || ctrl.listError !== undefined) && (
        <p className="projects-library-note" role="status">
          {copy(ctrl.confirmedUpdates ? 'wholeRead.library.retainedAfterWrite' : 'wholeRead.library.retained', {
            at: ctrl.value.projectFiles.readAt,
          })}
        </p>
      )}

      {ctrl.filter !== 'reference' && ctrl.files?.status === 'unavailable' && (
        <ErrorState
          title={copy('p3.library.directoryFailed')}
          description={failureLabel(ctrl.files.reason, copy)}
          diagnostic={{ label: copy('p5.panel.errorDetails'), content: ctrl.files.message }}
          retry={() => { void ctrl.refresh() }}
          retryLabel={copy('p3.library.retry')}
        />
      )}

      {ctrl.filter !== 'project' && ctrl.references?.status === 'unavailable' && (
        <ErrorState
          title={copy('p3.library.referencesFailed')}
          diagnostic={{ label: copy('p5.panel.errorDetails'), content: ctrl.references.message }}
          retry={() => { void ctrl.refresh() }}
          retryLabel={copy('p3.library.retry')}
        />
      )}

      {ctrl.loading && <LoadingState label={copy('p3.library.loading')} rows={3} />}

      <ul className="projects-library-entries" hidden={ctrl.loading && ctrl.value === undefined}>
        {ctrl.children.map(entry => {
          const path = [ctrl.directory, entry.name].filter(Boolean).join('/')
          const rowKey = selectionKey({ location: { kind: 'project-file', relativePath: path }, name: entry.name })
          return (
            <li key={`file:${entry.name}`} ref={element => ctrl.registerRowRef(rowKey, element)}>
              <ListRow
                className="projects-library-entry"
                icon={<FileTypeIcon {...(entry.type === 'directory' ? { kind: 'folder' as const } : { path })} size={20} />}
                trailing={<IconChevronRightOutlineRegular size={16} className="projects-library-chevron" />}
                onClick={event =>
                  entry.type === 'directory'
                    ? ctrl.browse(path)
                    : ctrl.read({ location: { kind: 'project-file', relativePath: path }, name: entry.name }, event.currentTarget)
                }
              >
                <span className="projects-library-entry-copy">
                  <strong>{entry.name}{entry.type === 'directory' ? '/' : ''}</strong>
                  <small title={path}>
                    {copy('p3.library.projectFile')} · {ctrl.directory ? `${ctrl.directory}/` : copy('p3.library.projectDirectory')}
                    {entry.type === 'other' ? ` · ${copy('p3.library.otherType')}` : ''}
                  </small>
                </span>
              </ListRow>
            </li>
          )
        })}
        {ctrl.entries.map(entry => {
          const rowKey = selectionKey({ location: { kind: 'reference', entryId: entry.id }, name: entry.name })
          const targetIcon =
            entry.target.kind === 'directory'
              ? { kind: 'folder' as const }
              : entry.target.kind === 'url'
                ? { kind: 'html' as const }
                : { path: entry.target.path }
          return (
            <li key={`reference:${entry.id}`} ref={element => ctrl.registerRowRef(rowKey, element)}>
              <ListRow
                className="projects-library-entry"
                icon={<FileTypeIcon {...targetIcon} size={20} />}
                trailing={<IconChevronRightOutlineRegular size={16} className="projects-library-chevron" />}
                onClick={event =>
                  ctrl.read({ location: { kind: 'reference', entryId: entry.id }, name: entry.name, entry }, event.currentTarget)
                }
              >
                <span className="projects-library-entry-copy">
                  <strong>{entry.name}</strong>
                  <small title={targetLocation(entry.target)}>
                    {ownershipLabel(entry, copy)} · {targetLocation(entry.target)}
                  </small>
                  {entry.description && (
                    <span className="projects-library-entry-description" title={entry.description}>
                      {entry.description}
                    </span>
                  )}
                </span>
              </ListRow>
              <Button
                className="projects-library-remove"
                variant="ghost"
                size="sm"
                type="button"
                disabled={ctrl.busy}
                aria-label={copy('p3.library.removeNamed', { name: entry.name })}
                onClick={event => { void ctrl.remove(entry, event.currentTarget) }}
              >
                {copy('p3.library.remove')}
              </Button>
            </li>
          )
        })}
      </ul>

      {!ctrl.loading && ctrl.listError === undefined && ctrl.value !== undefined && ctrl.count === 0 && (
        <EmptyState
          icon={<FileTypeIcon kind="folder" size={32} />}
          title={copy(ctrl.incomplete ? 'p3.library.emptyPartial' : ctrl.query ? 'p3.library.noMatches' : 'p3.library.empty')}
          description={!ctrl.query && !ctrl.incomplete ? copy('p3.library.emptyHelp') : undefined}
          actions={
            ctrl.query ? (
              <Button variant="outline" size="sm" type="button" onClick={() => ctrl.setQuery('')}>
                {copy('p3.library.clearSearch')}
              </Button>
            ) : !ctrl.addingReference ? (
              <Button variant="primary" size="sm" type="button" onClick={() => ctrl.setAddingReference(true)}>
                {copy('p3.library.addExternal')}
              </Button>
            ) : undefined
          }
        />
      )}

      {ctrl.filter !== 'reference' && ctrl.files?.status === 'directory' && ctrl.files.truncated && (
        <p className="projects-library-note" role="status">
          <StateDot state="warning" />
          {copy('p3.library.directoryTruncated')}
        </p>
      )}

      <LibraryAddReferenceForm
        copy={copy}
        open={ctrl.addingReference}
        onOpenChange={ctrl.setAddingReference}
        busy={ctrl.busy}
        pickWorkspaceDirectory={pickWorkspaceDirectory}
        onSubmit={ctrl.addReference}
      />

      {ctrl.feedback !== undefined && <Feedback text={ctrl.feedback} tone="success" onDone={ctrl.clearFeedback} />}
      {ctrl.actionError !== undefined && (
        <ErrorState
          title={copy('p3.library.actionFailed')}
          diagnostic={{ label: copy('p5.panel.errorDetails'), content: ctrl.actionError }}
          inline
        />
      )}
    </section>
  )
}
