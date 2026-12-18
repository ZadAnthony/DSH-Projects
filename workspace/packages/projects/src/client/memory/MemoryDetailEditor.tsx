import React, { useId, type FormEvent, type ReactNode, type RefObject } from 'react'
import { RefreshButton } from '../WorkflowControls.tsx'
import {
  Button,
  EmptyState,
  ErrorState,
  IconArchiveOutlineRegular,
  Input,
  LoadingState,
  Select,
  StateDot,
  Tag,
  Textarea,
  type ProjectsTranslate,
} from '../ui/index.ts'
import { formatUiDate } from '../ui/date-format.ts'
import type {
  MemoryDraft,
  MemoryScope,
  MemoryType,
  ProjectMemory,
  StoredMemoryDraft,
  StoredMemorySource,
} from '../../memory/memory-types.ts'
import type { ProjectMemorySettingsActions } from '../../public-types.ts'
import {
  memoryTypes,
  natureLabel,
  scopeLabel,
  scopeTargets,
  scopeWithTargets,
  sourceLabel,
  sourceTitle,
  typeLabel,
} from './memory-editor.ts'
import { MemorySourceEvidence, type MemorySourceRead } from './MemorySourceEvidence.tsx'
import type { MemoryBodyReadState } from './useMemoryController.ts'

export interface MemoryDetailEditorProps {
  readonly copy: ProjectsTranslate
  readonly editorRef: RefObject<HTMLFormElement | null>
  readonly scopeTargetsFieldRef: RefObject<HTMLSelectElement | null>
  readonly editorBodyRef: RefObject<HTMLTextAreaElement | null>
  readonly editEntryRef: RefObject<HTMLButtonElement | null>
  readonly readingTitleRef: RefObject<HTMLHeadingElement | null>
  readonly sourceEvidenceRef: RefObject<HTMLElement | null>
  readonly selection: 'memory' | 'requirements'
  readonly requirements?: ReactNode
  readonly selectedMemoryId: string | undefined
  readonly current: ProjectMemory | undefined
  readonly draft: StoredMemoryDraft | undefined
  readonly previousSources: readonly StoredMemorySource[]
  readonly bodyRead: MemoryBodyReadState | undefined
  readonly sourceRead: MemorySourceRead | undefined
  readonly editing: boolean
  readonly busy: boolean
  readonly draftDirty: boolean
  readonly writeUnconfirmed: boolean
  readonly scopeTargetsError: boolean
  readonly onScopeTargetsErrorChange: (value: boolean) => void
  readonly scopeOptions?: { readonly session: readonly { readonly id: string; readonly label: string }[] }
  readonly canReadSource: boolean
  readonly readSourceContent: ProjectMemorySettingsActions['readSourceContent']
  readonly onBackToList: () => void
  readonly onRetryBody: (memoryId: string) => void
  readonly onStartEdit: () => void
  readonly onSave: (event: FormEvent) => void
  readonly onCancelEdit: () => void
  readonly onPatch: (value: Partial<StoredMemoryDraft>) => void
  readonly onReadSource: (source: StoredMemorySource) => void
  readonly onReload: (memoryId: string) => void
  readonly onWithdraw: () => void
}

export function MemoryDetailEditor({
  copy,
  editorRef,
  scopeTargetsFieldRef,
  editorBodyRef,
  editEntryRef,
  readingTitleRef,
  sourceEvidenceRef,
  selection,
  requirements,
  selectedMemoryId,
  current,
  draft,
  previousSources,
  bodyRead,
  sourceRead,
  editing,
  busy,
  draftDirty,
  writeUnconfirmed,
  scopeTargetsError,
  onScopeTargetsErrorChange,
  scopeOptions,
  canReadSource,
  readSourceContent,
  onBackToList,
  onRetryBody,
  onStartEdit,
  onSave,
  onCancelEdit,
  onPatch,
  onReadSource,
  onReload,
  onWithdraw,
}: MemoryDetailEditorProps): ReactNode {
  const scopeTargetsErrorId = useId()

  const renderSource = (source: StoredMemorySource, index: number, previous = false): ReactNode => (
    <div key={`${previous ? 'previous' : 'current'}-${index}`} className="projects-memory-source">
      <details className="dsp-memory-source-locator">
        <summary>{sourceTitle(source, copy)}</summary>
        <p>{sourceLabel(source, copy)}</p>
      </details>
      {canReadSource && (
        <Button
          variant="ghost"
          size="sm"
          type="button"
          disabled={busy}
          onClick={() => onReadSource(source)}
        >
          {copy(previous ? 'p3.memory.source.previousAction' : 'p3.memory.source.action')}
        </Button>
      )}
    </div>
  )

  const sourceSection =
    draft === undefined ? null : (
      <section className="dsp-memory-sources" aria-label={copy('p3.memory.source.label')}>
        <h3>{copy('p3.memory.source.current')}</h3>
        {draft.sources.map((source, index) => renderSource(source, index))}
        {draft.sources.length === 0 && (
          <p className="dsp-settings-description">{copy('p3.memory.source.empty')}</p>
        )}
        {previousSources.length > 0 && (
          <details className="dsp-settings-help">
            <summary>{copy('p3.memory.source.previous', { count: previousSources.length })}</summary>
            <p>{copy('p3.memory.source.previousDescription')}</p>
            {previousSources.map((source, index) => renderSource(source, index, true))}
          </details>
        )}
        {current !== undefined && (
          <details className="dsp-settings-help">
            <summary>{copy('p3.memory.source.metadata')}</summary>
            <p>
              {copy('p3.memory.updated')}
              <time dateTime={current.updatedAt} title={current.updatedAt}>
                {formatUiDate(current.updatedAt, copy)}
              </time>
              {copy('p3.memory.revision', { revision: current.revision })}
            </p>
            <p>
              {copy('p3.memory.updatedBy', {
                actor: current.updatedBy === 'project-settings-user' ? copy('p3.memory.settingsUser') : current.updatedBy,
              })}
            </p>
            <p>{current.path}</p>
            <p>{copy('p3.memory.source.description')}</p>
          </details>
        )}
      </section>
    )

  return (
    <div className="dsp-memory-detail" tabIndex={-1}>
      <Button variant="ghost" size="sm" className="dsp-memory-back" type="button" onClick={onBackToList}>
        {copy('p3.memory.back')}
      </Button>

      {selection === 'memory' && bodyRead !== undefined && (
        bodyRead.status === 'loading' ? (
          <LoadingState label={copy('p3.memory.loadingBody')} rows={draft === undefined ? 3 : 0} />
        ) : (
          <ErrorState
            inline={draft !== undefined}
            title={copy('whole.memory.bodyError')}
            description={
              <>
                {bodyRead.message}
                {current !== undefined && <p>{copy('whole.memory.previousBody')}</p>}
              </>
            }
            {...(bodyRead.diagnostic === undefined
              ? {}
              : { diagnostic: { label: copy('p5.panel.errorDetails'), content: bodyRead.diagnostic } })}
            retry={busy || selectedMemoryId === undefined ? undefined : () => onRetryBody(selectedMemoryId)}
            retryLabel={copy('whole.memory.retryBody')}
          />
        )
      )}

      {selection === 'requirements' ? (
        requirements
      ) : draft === undefined ? (
        bodyRead === undefined && (
          <EmptyState
            icon={<IconArchiveOutlineRegular size={32} />}
            title={copy('p3.memory.detailEmpty')}
            description={copy('p3.memory.detailEmptyDescription')}
          />
        )
      ) : (
        <>
          {!editing && current !== undefined ? (
            <article className="dsp-memory-reading">
              <header className="dsp-memory-detail-heading">
                <div>
                  <h3 ref={readingTitleRef} tabIndex={-1}>
                    {draft.title}
                  </h3>
                  <p className="dsp-memory-item-meta">
                    <Tag tone="neutral">{typeLabel(draft.type, copy)}</Tag>
                    <span>
                      {copy('p3.memory.scopeValue', { scope: scopeLabel(draft.scope, copy) })}
                      {draft.scope.kind === 'project'
                        ? ''
                        : ` · ${
                            draft.scope.kind === 'session'
                              ? draft.scope.sessionIds
                                  .map(id => scopeOptions?.session.find(item => item.id === id)?.label ?? id)
                                  .join(copy('p5.common.listSeparator'))
                              : scopeTargets(draft.scope)
                          }`}
                    </span>
                    <time dateTime={current.updatedAt} title={current.updatedAt}>
                      {copy('p3.memory.updated')}
                      {formatUiDate(current.updatedAt, copy)}
                    </time>
                  </p>
                </div>
                <Button
                  ref={editEntryRef}
                  variant="ghost"
                  size="md"
                  type="button"
                  disabled={busy}
                  onClick={onStartEdit}
                >
                  {copy('p3.memory.edit')}
                </Button>
              </header>
              <div className="dsp-memory-body" aria-label={copy('p3.memory.savedBody')}>
                {draft.body}
              </div>
              <details className="dsp-settings-help">
                <summary>{copy('p3.memory.summaryDetails')}</summary>
                <p>{draft.summary}</p>
                <p>
                  {typeLabel(draft.type, copy)} · {natureLabel(draft.nature, copy)}
                </p>
              </details>
            </article>
          ) : (
            <form ref={editorRef} className="dsp-memory-edit-form" onSubmit={onSave}>
              <fieldset disabled={busy}>
                <legend>
                  {current === undefined ? copy('p3.memory.add') : copy('p3.memory.editTitle', { title: current.title })}
                </legend>
                <small>
                  {copy(writeUnconfirmed ? 'p3.memory.writeUnconfirmed' : draftDirty ? 'p3.memory.unsaved' : 'p3.memory.editing')}
                </small>
                <label className="dsp-field">
                  {copy('p3.memory.scope')}
                  <Select
                    aria-label={copy('p3.memory.scope')}
                    value={draft.scope.kind}
                    onValueChange={value => {
                      onScopeTargetsErrorChange(false)
                      onPatch({ scope: scopeWithTargets(value as MemoryScope['kind'], '') })
                    }}
                  >
                    <option value="project">{copy('p3.memory.scope.project')}</option>
                    <option value="session">{copy('p3.memory.scope.session')}</option>
                    <option value="file">{copy('p3.memory.scope.fileOrDirectory')}</option>
                    <option value="topic">{copy('p3.memory.scope.topic')}</option>
                  </Select>
                </label>

                {draft.scope.kind === 'session' && (
                  <label className="dsp-field">
                    {copy('p3.memory.targets')}
                    <Select
                      ref={scopeTargetsFieldRef}
                      className="dsp-memory-targets"
                      aria-label={copy('p3.memory.targets')}
                      multiple
                      required
                      value={scopeTargets(draft.scope).split('\n').filter(Boolean)}
                      aria-invalid={scopeTargetsError || undefined}
                      aria-describedby={scopeTargetsError ? scopeTargetsErrorId : undefined}
                      onInvalid={event => {
                        if (event.currentTarget.validity.valueMissing) onScopeTargetsErrorChange(true)
                      }}
                      onValueChange={values => {
                        onScopeTargetsErrorChange(false)
                        onPatch({ scope: scopeWithTargets('session', values.join('\n')) })
                      }}
                    >
                      {scopeOptions?.session.map(item => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </Select>
                    {scopeTargetsError && (
                      <small id={scopeTargetsErrorId} className="projects-ui__field-status" role="alert">
                        {copy('p3.memory.targetsRequired')}
                      </small>
                    )}
                    {scopeOptions === undefined && <small>{copy('p3.memory.targetsUnavailable')}</small>}
                  </label>
                )}

                {(draft.scope.kind === 'file' || draft.scope.kind === 'topic') && (
                  <label className="dsp-field">
                    {copy(draft.scope.kind === 'file' ? 'p3.memory.paths' : 'p3.memory.topics')}
                    <Textarea
                      required
                      rows={2}
                      value={scopeTargets(draft.scope)}
                      onChange={event =>
                        onPatch({
                          scope: scopeWithTargets(draft.scope.kind === 'file' ? 'file' : 'topic', event.target.value, true),
                        })
                      }
                    />
                  </label>
                )}

                <label className="dsp-field">
                  {copy('p3.memory.body')}
                  <Textarea
                    ref={editorBodyRef}
                    aria-label={copy('p3.memory.bodyLabel')}
                    required
                    rows={10}
                    value={draft.body}
                    onChange={event => onPatch({ body: event.target.value })}
                  />
                </label>

                <label className="dsp-field">
                  {copy('p3.memory.title')}
                  <Input
                    aria-label={copy('p3.memory.titleLabel')}
                    required
                    value={draft.title}
                    onChange={event => onPatch({ title: event.target.value })}
                  />
                </label>

                <label className="dsp-field">
                  {copy('p3.memory.summary')}
                  <Textarea
                    aria-label={copy('p3.memory.summaryLabel')}
                    required
                    rows={3}
                    value={draft.summary}
                    onChange={event => onPatch({ summary: event.target.value })}
                  />
                  <small>{copy('p3.memory.summaryDescription')}</small>
                </label>

                <div className="projects-memory-row">
                  <label className="dsp-field">
                    {copy('p3.memory.type')}
                    <Select
                      aria-label={copy('p3.memory.type')}
                      value={draft.type}
                      onValueChange={value => {
                        const type = value as MemoryType
                        onPatch({ type, ...(type === 'rule' ? { nature: 'confirmed' as const } : {}) })
                      }}
                    >
                      {memoryTypes.map(type => (
                        <option key={type} value={type}>
                          {typeLabel(type, copy)}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <label className="dsp-field">
                    {copy('p3.memory.nature')}
                    <Select
                      aria-label={copy('p3.memory.nature')}
                      value={draft.nature}
                      onValueChange={value => onPatch({ nature: value as MemoryDraft['nature'] })}
                    >
                      <option value="confirmed">{copy('p3.memory.nature.confirmed')}</option>
                      <option value="verified" disabled={draft.type === 'rule'}>
                        {copy('p3.memory.nature.verified')}
                      </option>
                      <option value="unverified" disabled={draft.type === 'rule'}>
                        {copy('p3.memory.nature.unverified')}
                      </option>
                    </Select>
                  </label>
                </div>

                <div className="dsp-settings-actions">
                  <Button variant="outline" size="md" type="button" onClick={onCancelEdit}>
                    {copy(current === undefined ? 'p3.memory.cancelAdd' : 'p3.memory.cancelEdit')}
                  </Button>
                  <Button
                    variant="primary"
                    size="md"
                    type="submit"
                    icon={busy ? <StateDot state="ongoing" /> : undefined}
                  >
                    {copy(busy ? 'p3.memory.processing' : 'p3.memory.save')}
                  </Button>
                </div>
              </fieldset>
            </form>
          )}

          {sourceSection}

          {sourceRead !== undefined && (
            <section
              ref={sourceEvidenceRef}
              tabIndex={-1}
              className="dsp-memory-evidence"
              aria-label={copy('p3.memory.source.evidence')}
            >
              <p className="dsp-settings-description dsp-memory-source-locator">
                {sourceTitle(sourceRead.source, copy)} · {sourceLabel(sourceRead.source, copy)}
              </p>
              {sourceRead.status === 'loading' && <LoadingState label={copy('whole.memory.loadingSource')} />}
              {sourceRead.status === 'error' && (
                <ErrorState
                  inline
                  title={copy('whole.memory.sourceError')}
                  diagnostic={{ label: copy('p5.panel.errorDetails'), content: sourceRead.message }}
                  retry={busy ? undefined : () => onReadSource(sourceRead.source)}
                  retryLabel={copy('whole.memory.retrySource')}
                />
              )}
              {sourceRead.status === 'ready' && 'view' in sourceRead && (
                <MemorySourceEvidence
                  key={JSON.stringify(sourceRead.source)}
                  view={sourceRead.view}
                  readContent={readSourceContent}
                  retry={() => onReadSource(sourceRead.source)}
                  copy={copy}
                />
              )}
              {sourceRead.status === 'ready' && 'text' in sourceRead && (
                <pre className="dsp-memory-source-text" aria-label={copy('p3.memory.source.content')}>
                  {sourceRead.text}
                </pre>
              )}
            </section>
          )}

          {current !== undefined && (
            <div className="dsp-memory-detail-footer">
              <RefreshButton
                translate={copy}
                disabled={busy}
                label={copy('p3.memory.reload')}
                onClick={() => onReload(current.id)}
              />
              <Button variant="outline" size="md" type="button" disabled={busy} onClick={onWithdraw}>
                {copy('p3.memory.withdraw')}
              </Button>
            </div>
          )}

          <details className="dsp-settings-help">
            <summary>{copy('p3.memory.help')}</summary>
            <p>{copy('p3.memory.helpDescription')}</p>
            <p>{copy('p3.memory.saveDescription')}</p>
            <p>{copy('p3.memory.withdrawDescription')}</p>
          </details>
        </>
      )}
    </div>
  )
}
