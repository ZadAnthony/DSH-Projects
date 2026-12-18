import React, { type MutableRefObject, type ReactNode, type RefObject } from 'react'
import {
  Button,
  EmptyState,
  ErrorState,
  IconArchiveOutlineRegular,
  IconChevronRightOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  LoadingState,
  Pill,
  StateDot,
  Tag,
  type ProjectsTranslate,
} from '../ui/index.ts'
import { formatUiDate } from '../ui/date-format.ts'
import type { MemoryIndexEntry, MemorySnapshot, MemoryType } from '../../memory/memory-types.ts'
import { memoryTypes, scopeLabel, typeLabel } from './memory-editor.ts'

export interface MemoryDirectoryListProps {
  readonly copy: ProjectsTranslate
  readonly listInvokerRef: MutableRefObject<HTMLElement | undefined>
  readonly addEntryRef: RefObject<HTMLButtonElement | null>
  readonly query: string
  readonly onQueryChange: (value: string) => void
  readonly filter: MemoryType | 'all'
  readonly onFilterChange: (value: MemoryType | 'all') => void
  readonly snapshot: MemorySnapshot | undefined
  readonly visibleEntries: readonly MemoryIndexEntry[] | undefined
  readonly isEmpty: boolean
  readonly busy: boolean
  readonly listBusy: boolean
  readonly listError: string | undefined
  readonly editing: boolean
  readonly selection: 'memory' | 'requirements'
  readonly selectedMemoryId: string | undefined
  readonly hasRequirements: boolean
  readonly hasDestination: boolean
  readonly destinationTitle: string
  readonly onAddMemory: () => void
  readonly onRefresh: () => void
  readonly onResumeDetail: () => void
  readonly onOpenRequirements: () => void
  readonly onOpenMemory: (id: string) => void
}

export function MemoryDirectoryList({
  copy,
  listInvokerRef,
  addEntryRef,
  query,
  onQueryChange,
  filter,
  onFilterChange,
  snapshot,
  visibleEntries,
  isEmpty,
  busy,
  listBusy,
  listError,
  editing,
  selection,
  selectedMemoryId,
  hasRequirements,
  hasDestination,
  destinationTitle,
  onAddMemory,
  onRefresh,
  onResumeDetail,
  onOpenRequirements,
  onOpenMemory,
}: MemoryDirectoryListProps): ReactNode {
  return (
    <nav
      className="dsp-memory-list"
      tabIndex={-1}
      aria-label={copy('p3.memory.directory')}
      onFocusCapture={event => {
        listInvokerRef.current = event.target as HTMLElement
      }}
      onClickCapture={event => {
        const invoker = (event.target as Element).closest<HTMLElement>('button')
        if (invoker !== null) listInvokerRef.current = invoker
      }}
    >
      <div className="dsp-memory-toolbar">
        <Input
          className="dsp-memory-search"
          type="search"
          icon={<IconSearchOutlineRegular />}
          aria-label={copy('p3.memory.search')}
          placeholder={copy('p3.memory.search')}
          value={query}
          onChange={event => onQueryChange(event.target.value)}
        />
        <div className="dsp-settings-actions">
          {!isEmpty && (
            <Button
              ref={addEntryRef}
              variant={editing || selection === 'requirements' ? 'ghost' : 'primary'}
              size="md"
              type="button"
              disabled={busy}
              onClick={onAddMemory}
            >
              {copy('p3.memory.add')}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={busy || listBusy}
            aria-busy={listBusy}
            aria-label={copy('p3.memory.refresh')}
            title={copy('p3.memory.refresh')}
            icon={listBusy ? <StateDot state="ongoing" /> : <IconRefreshOutlineRegular />}
            onClick={onRefresh}
          />
        </div>
      </div>

      {hasDestination && (
        <Button
          variant="ghost"
          size="sm"
          className="dsp-memory-resume"
          type="button"
          onClick={onResumeDetail}
        >
          {copy(editing ? 'p3.memory.resumeDraft' : 'p3.memory.resume', { title: destinationTitle })}
        </Button>
      )}

      {hasRequirements && (
        <Button
          variant="ghost"
          size="md"
          className="dsp-memory-list-item dsp-memory-requirements"
          type="button"
          disabled={busy && selection !== 'requirements'}
          aria-current={selection === 'requirements' ? 'true' : undefined}
          onClick={onOpenRequirements}
        >
          <span className="dsp-memory-item-title">
            <strong>{copy('p3.memory.requirements')}</strong>
            <IconChevronRightOutlineRegular className="dsp-memory-entry-arrow" size={16} aria-hidden="true" />
          </span>
          <span>{copy('p3.memory.requirementsDescription')}</span>
        </Button>
      )}

      <header className="dsp-memory-list-heading">
        <strong>
          {copy('p3.memory.shared')}
          {snapshot === undefined ? '' : copy('p3.memory.count', { count: snapshot.entries.length })}
        </strong>
      </header>

      <div className="dsp-memory-filter" role="group" aria-label={copy('p3.memory.typeFilter')}>
        <Pill active={filter === 'all'} aria-pressed={filter === 'all'} onClick={() => onFilterChange('all')}>
          {copy('p3.memory.all')}
        </Pill>
        {memoryTypes.map(type => (
          <Pill key={type} active={filter === type} aria-pressed={filter === type} onClick={() => onFilterChange(type)}>
            {typeLabel(type, copy)}
          </Pill>
        ))}
      </div>

      {listError !== undefined && (
        <ErrorState
          inline={snapshot !== undefined}
          title={copy('p3.memory.listError')}
          description={snapshot !== undefined ? copy('whole.memory.previousList') : undefined}
          diagnostic={{ label: copy('p5.panel.errorDetails'), content: listError }}
          retry={busy || listBusy ? undefined : onRefresh}
          retryLabel={copy('p3.memory.retry')}
        />
      )}

      {snapshot === undefined ? (
        listError === undefined && <LoadingState label={copy('p3.memory.loadingList')} rows={3} />
      ) : listError !== undefined ? null : isEmpty ? (
        <EmptyState
          icon={<IconArchiveOutlineRegular size={32} />}
          title={copy('p3.memory.empty')}
          description={copy('p3.memory.emptyDescription')}
          actions={
            <Button
              ref={addEntryRef}
              variant={editing || selection === 'requirements' ? 'ghost' : 'primary'}
              size="md"
              disabled={busy}
              onClick={onAddMemory}
            >
              {copy('p3.memory.add')}
            </Button>
          }
        />
      ) : null}

      <div role="status" aria-live="polite" aria-atomic="true">
        {snapshot !== undefined && listError === undefined && !isEmpty && visibleEntries?.length === 0 && (
          <EmptyState title={copy('p3.memory.noMatches')} description={copy('p3.memory.noMatchesDescription')} />
        )}
      </div>

      {visibleEntries?.map(item => {
        const selected = selection === 'memory' && selectedMemoryId === item.id
        return (
          <Button
            variant="ghost"
            size="md"
            className="dsp-memory-list-item"
            key={item.id}
            type="button"
            disabled={busy && !selected}
            aria-current={selected ? 'true' : undefined}
            onClick={() => onOpenMemory(item.id)}
          >
            <span className="dsp-memory-item-title">
              <strong>{item.title}</strong>
              <Tag tone="neutral">{typeLabel(item.type, copy)}</Tag>
              <IconChevronRightOutlineRegular className="dsp-memory-entry-arrow" size={16} aria-hidden="true" />
            </span>
            <span className="dsp-memory-item-summary">{item.summary}</span>
            <span className="dsp-memory-item-meta">
              <time dateTime={item.updatedAt} title={item.updatedAt}>
                {copy('p3.memory.updated')}
                {formatUiDate(item.updatedAt, copy)}
              </time>
              <span>{scopeLabel(item.scope, copy)}</span>
            </span>
          </Button>
        )
      })}
    </nav>
  )
}
