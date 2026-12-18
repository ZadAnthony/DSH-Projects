import { useEffect, useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import type { ProjectsTranslate } from '../ui/index.ts'
import { applySettingsDraftDiscards, useSettingsDraftGuard, type RegisterSettingsDraftGuard } from '../settings-drafts.ts'
import type {
  MemoryIndexEntry,
  MemorySnapshot,
  MemoryType,
  ProjectMemory,
  StoredMemoryDraft,
  StoredMemorySource,
} from '../../memory/memory-types.ts'
import type { ProjectMemorySettingsActions } from '../../public-types.ts'
import type { MemorySourceRead } from './MemorySourceEvidence.tsx'
import { useMemoryFocusLayout, type MemoryFocusLayout } from './useMemoryFocusLayout.ts'
import { useMemoryDirectoryState } from './useMemoryDirectoryState.ts'
import { useMemoryEditorState, type MemoryBodyReadState } from './useMemoryEditorState.ts'
import { useMemorySourceEvidence } from './useMemorySourceEvidence.ts'

export type { MemoryBodyReadState }

export interface UseMemoryControllerParams {
  readonly projectId: string
  readonly actions: ProjectMemorySettingsActions
  readonly registerUnsavedGuard?: RegisterSettingsDraftGuard
  readonly beforeNavigate?: () => boolean
  readonly requestNavigate?: (continuation: () => void) => void
  readonly initialMemoryId?: string
  readonly copy: ProjectsTranslate
}

export interface MemoryController {
  readonly layout: MemoryFocusLayout
  readonly snapshot: MemorySnapshot | undefined
  readonly filter: MemoryType | 'all'
  readonly setFilter: (value: MemoryType | 'all') => void
  readonly query: string
  readonly setQuery: (value: string) => void
  readonly pane: 'list' | 'detail'
  readonly setPane: (value: 'list' | 'detail') => void
  readonly scopeTargetsError: boolean
  readonly setScopeTargetsError: (value: boolean) => void
  readonly selectedMemoryId: string | undefined
  readonly current: ProjectMemory | undefined
  readonly draft: StoredMemoryDraft | undefined
  readonly selection: 'memory' | 'requirements'
  readonly busy: boolean
  readonly listBusy: boolean
  readonly listError: string | undefined
  readonly bodyRead: MemoryBodyReadState | undefined
  readonly editing: boolean
  readonly notice: string
  readonly feedback: { readonly text: string; readonly id: number } | undefined
  readonly clearFeedback: () => void
  readonly writeUnconfirmed: boolean
  readonly draftDirty: boolean
  readonly sourceRead: MemorySourceRead | undefined
  readonly pendingNavigation: { readonly continue: () => void } | undefined
  readonly cancelPendingNavigation: () => void
  readonly confirmNavigation: () => void
  readonly visibleEntries: readonly MemoryIndexEntry[] | undefined
  readonly previousSources: readonly StoredMemorySource[]
  readonly isEmpty: boolean
  readonly hasDestination: boolean
  readonly destinationTitle: string
  readonly refresh: (selectFirst?: boolean) => Promise<void>
  readonly read: (id: string, reveal?: boolean) => Promise<void>
  readonly save: (event: FormEvent) => Promise<void>
  readonly withdraw: () => Promise<void>
  readonly readSource: (source: StoredMemorySource) => Promise<void>
  readonly patch: (value: Partial<StoredMemoryDraft>) => void
  readonly startEdit: () => void
  readonly cancelEditor: () => void
  readonly addMemory: () => void
  readonly openMemory: (id: string) => void
  readonly openRequirements: () => void
  readonly navigate: (continuation: () => void) => void
}

/** Orchestrates memory directory, detail editor, source inspection, focus layout, and unsaved-draft navigation guards. */
export function useMemoryController({
  projectId,
  actions,
  registerUnsavedGuard,
  beforeNavigate,
  requestNavigate,
  initialMemoryId,
  copy,
}: UseMemoryControllerParams): MemoryController {
  const [pendingNavigation, setPendingNavigation] = useState<{ continue: () => void }>()

  const active = useRef(true)
  const requestVersion = useRef(0)
  const latestActions = useRef(actions)
  latestActions.current = actions

  const layoutRef = useRef<MemoryFocusLayout | undefined>(undefined)
  const clearSourceRef = useRef<() => void>(() => {})
  const refreshRef = useRef<(selectFirst?: boolean) => Promise<void>>(async () => {})
  const selectFirstRef = useRef<(id: string) => Promise<void>>(async () => {})

  const editor = useMemoryEditorState({
    projectId,
    latestActions,
    activeRef: active,
    requestVersionRef: requestVersion,
    layoutRef,
    clearSourceRef,
    refreshRef,
    copy,
  })
  selectFirstRef.current = id => editor.read(id, false)

  const source = useMemorySourceEvidence({
    projectId,
    busy: editor.busy,
    setBusy: editor.setBusy,
    setPane: editor.setPane,
    latestActions,
    activeRef: active,
    requestVersionRef: requestVersion,
    layoutRef,
    copy,
  })
  clearSourceRef.current = source.clearSource

  const directory = useMemoryDirectoryState({
    projectId,
    latestActions,
    activeRef: active,
    requestVersionRef: requestVersion,
    onSelectFirstRef: selectFirstRef,
    copy,
  })
  refreshRef.current = directory.refresh

  const layout = useMemoryFocusLayout({
    pane: editor.pane,
    editing: editor.editing,
    busy: editor.busy,
    selection: editor.selection,
    selectedMemoryId: editor.selectedMemoryId,
    currentId: editor.current?.id,
    sourceRead: source.sourceRead,
    detailRevealVersion: editor.detailRevealVersion,
    requestVersionRef: requestVersion,
    sourceRequestVersionRef: source.sourceRequestVersionRef,
  })
  layoutRef.current = layout

  const draftState = { dirty: editor.draftDirty, busy: editor.busy, discard: editor.discard }
  useSettingsDraftGuard(registerUnsavedGuard, 'memory', draftState)

  const navigate = (continuation: () => void): void => {
    if (requestNavigate !== undefined) {
      requestNavigate(continuation)
      return
    }
    if (beforeNavigate !== undefined) {
      if (beforeNavigate()) continuation()
      return
    }
    if (draftState.busy) return
    if (draftState.dirty) {
      setPendingNavigation({ continue: continuation })
      return
    }
    continuation()
  }

  const confirmNavigation = (): void => {
    if (pendingNavigation === undefined || !applySettingsDraftDiscards([draftState])) return
    const continuation = pendingNavigation.continue
    flushSync(() => setPendingNavigation(undefined))
    continuation()
  }

  useEffect(() => {
    active.current = true
    void directory.refresh(initialMemoryId === undefined)
    if (initialMemoryId !== undefined) void editor.read(initialMemoryId)
    return () => {
      active.current = false
      requestVersion.current++
      directory.invalidateListRequests()
      source.invalidateSourceRequests()
    }
  }, [])

  const addMemory = (): void => navigate(editor.enterAddMode)

  const openMemory = (id: string): void => {
    // Preserve a loaded draft or pending read; a failed read with no content can retry.
    if (
      editor.selection === 'memory' &&
      editor.selectedMemoryId === id &&
      (editor.current !== undefined || editor.draft !== undefined || editor.busy)
    ) {
      editor.revealCurrentDetail()
      return
    }
    navigate(() => {
      editor.bumpDetailReveal()
      void editor.read(id)
    })
  }

  const lastAppliedInitialMemoryId = useRef(initialMemoryId)
  const openMemoryRef = useRef(openMemory)
  openMemoryRef.current = openMemory
  useEffect(() => {
    if (initialMemoryId === lastAppliedInitialMemoryId.current) return
    lastAppliedInitialMemoryId.current = initialMemoryId
    if (initialMemoryId !== undefined) openMemoryRef.current(initialMemoryId)
  }, [initialMemoryId])

  const openRequirements = (): void => {
    if (editor.selection === 'requirements') {
      editor.revealCurrentDetail()
      return
    }
    navigate(editor.enterRequirementsMode)
  }

  return {
    layout,
    snapshot: directory.snapshot,
    filter: directory.filter,
    setFilter: directory.setFilter,
    query: directory.query,
    setQuery: directory.setQuery,
    pane: editor.pane,
    setPane: editor.setPane,
    scopeTargetsError: editor.scopeTargetsError,
    setScopeTargetsError: editor.setScopeTargetsError,
    selectedMemoryId: editor.selectedMemoryId,
    current: editor.current,
    draft: editor.draft,
    selection: editor.selection,
    busy: editor.busy,
    listBusy: directory.listBusy,
    listError: directory.listError,
    bodyRead: editor.bodyRead,
    editing: editor.editing,
    notice: editor.notice,
    feedback: editor.feedback,
    clearFeedback: editor.clearFeedback,
    writeUnconfirmed: editor.writeUnconfirmed,
    draftDirty: editor.draftDirty,
    sourceRead: source.sourceRead,
    pendingNavigation,
    cancelPendingNavigation: () => setPendingNavigation(undefined),
    confirmNavigation,
    visibleEntries: directory.visibleEntries,
    previousSources: editor.previousSources,
    isEmpty: directory.isEmpty,
    hasDestination: editor.hasDestination,
    destinationTitle: editor.destinationTitle,
    refresh: directory.refresh,
    read: editor.read,
    save: editor.save,
    withdraw: editor.withdraw,
    readSource: source.readSource,
    patch: editor.patch,
    startEdit: editor.startEdit,
    cancelEditor: editor.cancelEditor,
    addMemory,
    openMemory,
    openRequirements,
    navigate,
  }
}
