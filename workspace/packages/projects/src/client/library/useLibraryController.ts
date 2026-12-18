import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'

import type {
  LibraryClientActions,
  LibraryEntry,
  LibraryListing,
  LibraryOpenResult,
} from '../../library/library-contract.ts'
import { formatErrorMessage, isElementFocusable, type ProjectsTranslate } from '../ui/index.ts'
import { selectionKey, targetLocation, type LibrarySelection } from './library-helpers.ts'
import type { LibraryAddReferenceSubmission } from './LibraryAddReferenceForm.tsx'

export type LibraryFilter = 'all' | 'project' | 'reference'

export interface UseLibraryControllerParams {
  readonly projectId: string
  readonly sessionId: string
  readonly actions: LibraryClientActions
  readonly onRead?: (selection: LibrarySelection, opener?: HTMLElement) => void
  readonly active: boolean
  readonly copy: ProjectsTranslate
}

export interface LibraryController {
  readonly activated: boolean
  readonly directory: string
  readonly loading: boolean
  readonly listError: string | undefined
  readonly value: LibraryListing | undefined
  readonly files: LibraryListing['projectFiles'] | undefined
  readonly references: LibraryListing['references'] | undefined
  readonly confirmedUpdates: boolean
  readonly entries: readonly LibraryEntry[]
  readonly children: readonly Extract<LibraryListing['projectFiles'], { status: 'directory' }>['entries'][number][]
  readonly count: number
  readonly incomplete: boolean
  readonly query: string
  readonly setQuery: (value: string) => void
  readonly filter: LibraryFilter
  readonly setFilter: (value: LibraryFilter) => void
  readonly selected: LibrarySelection | undefined
  readonly opened: LibraryOpenResult | undefined
  readonly opening: boolean
  readonly readError: string | undefined
  readonly busy: boolean
  readonly addingReference: boolean
  readonly setAddingReference: (open: boolean) => void
  readonly feedback: string | undefined
  readonly clearFeedback: () => void
  readonly actionError: string | undefined
  readonly listElement: RefObject<HTMLElement | null>
  readonly directoryNavigation: RefObject<HTMLElement | null>
  readonly onListScroll: (scrollTop: number) => void
  readonly registerRowRef: (key: string, element: HTMLLIElement | null) => void
  readonly refresh: () => Promise<void>
  readonly open: (selection: LibrarySelection) => Promise<void>
  readonly closeReader: () => void
  readonly browse: (path: string) => void
  readonly read: (selection: LibrarySelection, opener: HTMLElement) => void
  readonly addReference: (input: LibraryAddReferenceSubmission, onSaved: () => void) => Promise<void>
  readonly remove: (entry: LibraryEntry, opener: HTMLElement) => Promise<void>
}

/** Library directory browsing, reference CRUD, search/filtering, and focus/scroll restoration state machine. */
export function useLibraryController({
  projectId,
  sessionId,
  actions,
  onRead,
  active,
  copy,
}: UseLibraryControllerParams): LibraryController {
  const request = useMemo(() => ({ projectId, sessionId }), [projectId, sessionId])
  const [activated, setActivated] = useState(active)
  if (active && !activated) setActivated(true)

  const [directory, setDirectory] = useState('')
  const [listing, setListing] = useState<{
    readonly directory: string
    readonly value: LibraryListing
    readonly confirmedUpdates?: true
  }>()
  const [listRead, setListRead] = useState<{
    readonly directory: string
    readonly loading: boolean
    readonly error?: string
  }>({ directory: '', loading: true })
  const loading = listRead.directory !== directory || listRead.loading
  const listError = listRead.directory === directory ? listRead.error : undefined

  const [actionError, setActionError] = useState<string>()
  const [readError, setReadError] = useState<string>()
  const [feedback, setFeedback] = useState<string>()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<LibraryFilter>('all')
  const [selected, setSelected] = useState<LibrarySelection>()
  const selectedRef = useRef<LibrarySelection | undefined>(undefined)
  const [opened, setOpened] = useState<LibraryOpenResult>()
  const [opening, setOpening] = useState(false)
  const [busy, setBusy] = useState(false)
  const [addingReference, setAddingReference] = useState(false)

  const epoch = useRef(0)
  const openEpoch = useRef(0)
  const listAbort = useRef<AbortController | undefined>(undefined)
  const openAbort = useRef<AbortController | undefined>(undefined)
  const alive = useRef(true)
  const listElement = useRef<HTMLElement>(null)
  const directoryNavigation = useRef<HTMLElement>(null)
  const listScrollTop = useRef(0)
  const readerOpener = useRef<HTMLElement | undefined>(undefined)
  const readerOpenerKey = useRef<string | undefined>(undefined)
  const listRows = useRef(new Map<string, HTMLLIElement>())
  const returnFocus = useRef(false)

  useLayoutEffect(() => {
    if (selected !== undefined || !returnFocus.current) return
    returnFocus.current = false
    const original = readerOpener.current
    const row =
      readerOpenerKey.current === undefined
        ? undefined
        : listRows.current.get(readerOpenerKey.current)?.firstElementChild
    const target = isElementFocusable(original)
      ? original
      : isElementFocusable(row)
        ? row
        : listElement.current
    if (isElementFocusable(target)) target.focus({ preventScroll: true })
  }, [selected])

  const refresh = useCallback(async () => {
    const version = ++epoch.current
    listAbort.current?.abort()
    const controller = new AbortController()
    listAbort.current = controller
    setListRead({ directory, loading: true })
    setListing(previous => (previous?.directory === directory ? previous : undefined))
    try {
      const value = await actions.list({ ...request, directory }, controller.signal)
      if (version === epoch.current) setListing({ directory, value })
    } catch (error) {
      if (version === epoch.current && !controller.signal.aborted) {
        setListRead({ directory, loading: false, error: formatErrorMessage(error) })
      }
    } finally {
      if (version === epoch.current) setListRead(previous => ({ ...previous, loading: false }))
    }
  }, [actions, request, directory])
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  useEffect(() => {
    if (!activated) return
    void refresh()
    return () => {
      epoch.current++
      listAbort.current?.abort()
    }
  }, [activated, refresh])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      openEpoch.current++
      openAbort.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (selected === undefined && listElement.current !== null) {
      listElement.current.scrollTop = listScrollTop.current
    }
  }, [selected])

  const open = useCallback(
    async (selection: LibrarySelection) => {
      const version = ++openEpoch.current
      openAbort.current?.abort()
      const controller = new AbortController()
      openAbort.current = controller
      selectedRef.current = selection
      setSelected(selection)
      setOpened(undefined)
      setOpening(true)
      setReadError(undefined)
      try {
        const value = await actions.open({ ...request, location: selection.location }, controller.signal)
        if (version === openEpoch.current) setOpened(value)
      } catch (error) {
        if (version === openEpoch.current && !controller.signal.aborted) {
          setReadError(formatErrorMessage(error))
        }
      } finally {
        if (version === openEpoch.current) setOpening(false)
      }
    },
    [actions, request],
  )

  const closeReader = (): void => {
    returnFocus.current = selectedRef.current !== undefined
    openEpoch.current++
    openAbort.current?.abort()
    selectedRef.current = undefined
    setSelected(undefined)
    setOpened(undefined)
    setOpening(false)
    setReadError(undefined)
  }

  const browse = (path: string): void => {
    // 目录行会随请求卸载；先交给稳定导航区，异步完成不再抢用户已转移的焦点。
    directoryNavigation.current?.focus({ preventScroll: true })
    closeReader()
    listScrollTop.current = 0
    setDirectory(path)
  }

  const read = (selection: LibrarySelection, opener: HTMLElement): void => {
    listScrollTop.current = listElement.current?.scrollTop ?? 0
    readerOpener.current = opener
    readerOpenerKey.current = selectionKey(selection)
    if (onRead !== undefined) onRead(selection, opener)
    else void open(selection)
  }

  const addReference = async (input: LibraryAddReferenceSubmission, onSaved: () => void): Promise<void> => {
    if (busy) return
    setBusy(true)
    setActionError(undefined)
    setFeedback(undefined)
    try {
      const entry = await actions.add({ ...request, ...input })
      if (!alive.current) return
      if (entry.projectId !== projectId) throw new Error(copy('wholeRead.library.writeScopeMismatch'))
      setListing(previous =>
        previous?.value.references.status !== 'ready'
          ? previous
          : {
              ...previous,
              confirmedUpdates: true,
              value: {
                ...previous.value,
                references: {
                  status: 'ready',
                  entries: [...previous.value.references.entries.filter(value => value.id !== entry.id), entry],
                },
              },
            },
      )
      onSaved()
      setFeedback(copy('p3.library.referenceSaved'))
      await refreshRef.current()
    } catch (error) {
      if (alive.current) setActionError(formatErrorMessage(error))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const remove = async (entry: LibraryEntry, opener: HTMLElement): Promise<void> => {
    if (busy) return
    if (document.activeElement === opener) directoryNavigation.current?.focus({ preventScroll: true })
    setBusy(true)
    setActionError(undefined)
    setFeedback(undefined)
    try {
      await actions.remove({ ...request, entryId: entry.id })
      if (!alive.current) return
      setListing(previous =>
        previous?.value.references.status !== 'ready'
          ? previous
          : {
              ...previous,
              confirmedUpdates: true,
              value: {
                ...previous.value,
                references: {
                  status: 'ready',
                  entries: previous.value.references.entries.filter(value => value.id !== entry.id),
                },
              },
            },
      )
      const current = selectedRef.current?.location
      if (current?.kind === 'reference' && current.entryId === entry.id) closeReader()
      setFeedback(copy('p3.library.referenceRemoved'))
      await refreshRef.current()
    } catch (error) {
      if (alive.current) setActionError(formatErrorMessage(error))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const value = listing?.directory === directory ? listing.value : undefined
  const files = value?.projectFiles
  const references = value?.references
  const normalizedQuery = query.toLocaleLowerCase()
  const matches = (text: string): boolean => text.toLocaleLowerCase().includes(normalizedQuery)
  const entries =
    filter !== 'project' && references?.status === 'ready'
      ? references.entries.filter(entry => matches(`${entry.name}\n${entry.description}\n${targetLocation(entry.target)}`))
      : []
  const children =
    filter !== 'reference' && files?.status === 'directory'
      ? files.entries.filter(entry => matches(`${entry.name}\n${files.absolutePath}/${entry.name}`))
      : []
  const count = children.length + entries.length
  const incomplete =
    listError !== undefined ||
    (filter !== 'reference' && (files?.status === 'unavailable' || (files?.status === 'directory' && files.truncated))) ||
    (filter !== 'project' && references?.status === 'unavailable')

  return {
    activated,
    directory,
    loading,
    listError,
    value,
    files,
    references,
    confirmedUpdates: listing?.confirmedUpdates === true,
    entries,
    children,
    count,
    incomplete,
    query,
    setQuery,
    filter,
    setFilter,
    selected,
    opened,
    opening,
    readError,
    busy,
    addingReference,
    setAddingReference,
    feedback,
    clearFeedback: () => setFeedback(undefined),
    actionError,
    listElement,
    directoryNavigation,
    onListScroll: scrollTop => {
      listScrollTop.current = scrollTop
    },
    registerRowRef: (key, element) => {
      if (element === null) listRows.current.delete(key)
      else listRows.current.set(key, element)
    },
    refresh,
    open,
    closeReader,
    browse,
    read,
    addReference,
    remove,
  }
}
