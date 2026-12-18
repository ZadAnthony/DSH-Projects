import { useMemo, useRef, useState, type MutableRefObject } from 'react'
import { formatErrorMessage, type ProjectsTranslate } from '../ui/index.ts'
import type { MemoryIndexEntry, MemorySnapshot, MemoryType } from '../../memory/memory-types.ts'
import type { ProjectMemorySettingsActions } from '../../public-types.ts'

export interface UseMemoryDirectoryStateParams {
  readonly projectId: string
  readonly latestActions: MutableRefObject<ProjectMemorySettingsActions>
  readonly activeRef: MutableRefObject<boolean>
  readonly requestVersionRef: MutableRefObject<number>
  readonly onSelectFirstRef: MutableRefObject<(id: string) => Promise<void>>
  readonly copy: ProjectsTranslate
}

export interface MemoryDirectoryState {
  readonly snapshot: MemorySnapshot | undefined
  readonly filter: MemoryType | 'all'
  readonly setFilter: (value: MemoryType | 'all') => void
  readonly query: string
  readonly setQuery: (value: string) => void
  readonly listBusy: boolean
  readonly listError: string | undefined
  readonly visibleEntries: readonly MemoryIndexEntry[] | undefined
  readonly isEmpty: boolean
  readonly refresh: (selectFirst?: boolean) => Promise<void>
  readonly invalidateListRequests: () => void
}

/** Directory snapshot loading, type/keyword filtering, and request-version fencing. */
export function useMemoryDirectoryState({
  projectId,
  latestActions,
  activeRef,
  requestVersionRef,
  onSelectFirstRef,
  copy,
}: UseMemoryDirectoryStateParams): MemoryDirectoryState {
  const [snapshot, setSnapshot] = useState<MemorySnapshot>()
  const [filter, setFilter] = useState<MemoryType | 'all'>('all')
  const [query, setQuery] = useState('')
  const [listBusy, setListBusy] = useState(false)
  const [listError, setListError] = useState<string>()
  const listRequestVersion = useRef(0)

  const refresh = async (selectFirst = false): Promise<void> => {
    const version = ++listRequestVersion.current
    const selectionVersion = requestVersionRef.current
    setListBusy(true)
    setListError(undefined)
    try {
      const value = await latestActions.current.list()
      if (!activeRef.current || version !== listRequestVersion.current) return
      if (value.projectId !== projectId) throw new Error(copy('p3.memory.error.listProject'))
      setSnapshot(value)
      // Initial loading must not replace a draft or destination chosen while the list was pending.
      if (selectFirst && selectionVersion === requestVersionRef.current && value.entries[0] !== undefined) {
        await onSelectFirstRef.current(value.entries[0].id)
      }
    } catch (error) {
      if (activeRef.current && version === listRequestVersion.current) {
        setListError(formatErrorMessage(error))
      }
    } finally {
      if (activeRef.current && version === listRequestVersion.current) setListBusy(false)
    }
  }

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleEntries = useMemo(
    () =>
      snapshot?.entries.filter(
        item =>
          (filter === 'all' || item.type === filter) &&
          (normalizedQuery === '' || `${item.title} ${item.summary}`.toLocaleLowerCase().includes(normalizedQuery)),
      ),
    [snapshot, filter, normalizedQuery],
  )

  return {
    snapshot,
    filter,
    setFilter,
    query,
    setQuery,
    listBusy,
    listError,
    visibleEntries,
    isEmpty: snapshot?.entries.length === 0,
    refresh,
    invalidateListRequests: () => {
      listRequestVersion.current++
    },
  }
}
