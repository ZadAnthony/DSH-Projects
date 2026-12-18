import { useMemo, useRef, useState, type FormEvent, type MutableRefObject } from 'react'
import { formatErrorMessage, type ProjectsTranslate } from '../ui/index.ts'
import type {
  MemoryWriteResult,
  ProjectMemory,
  StoredMemoryDraft,
  StoredMemorySource,
} from '../../memory/memory-types.ts'
import { memoryMutationFailure } from '../../memory/memory-types.ts'
import type { ProjectMemorySettingsActions } from '../../public-types.ts'
import {
  emptyMemoryDraft,
  memoryDraftKey,
  memoryEditInput,
  memoryErrorText,
  memoryOutcome,
} from './memory-editor.ts'
import type { MemoryFocusLayout } from './useMemoryFocusLayout.ts'

export type MemoryBodyReadState =
  | { status: 'loading' }
  | { status: 'error'; message?: string; diagnostic?: string }

export interface UseMemoryEditorStateParams {
  readonly projectId: string
  readonly latestActions: MutableRefObject<ProjectMemorySettingsActions>
  readonly activeRef: MutableRefObject<boolean>
  readonly requestVersionRef: MutableRefObject<number>
  readonly layoutRef: MutableRefObject<MemoryFocusLayout | undefined>
  readonly clearSourceRef: MutableRefObject<() => void>
  readonly refreshRef: MutableRefObject<(selectFirst?: boolean) => Promise<void>>
  readonly copy: ProjectsTranslate
}

export interface MemoryEditorState {
  readonly pane: 'list' | 'detail'
  readonly setPane: (value: 'list' | 'detail') => void
  readonly detailRevealVersion: number
  readonly scopeTargetsError: boolean
  readonly setScopeTargetsError: (value: boolean) => void
  readonly selectedMemoryId: string | undefined
  readonly current: ProjectMemory | undefined
  readonly draft: StoredMemoryDraft | undefined
  readonly selection: 'memory' | 'requirements'
  readonly busy: boolean
  readonly setBusy: (value: boolean) => void
  readonly bodyRead: MemoryBodyReadState | undefined
  readonly editing: boolean
  readonly notice: string
  readonly feedback: { readonly text: string; readonly id: number } | undefined
  readonly clearFeedback: () => void
  readonly writeUnconfirmed: boolean
  readonly draftDirty: boolean
  readonly previousSources: readonly StoredMemorySource[]
  readonly hasDestination: boolean
  readonly destinationTitle: string
  readonly discard: () => void
  readonly cancelEditor: () => void
  readonly read: (id: string, reveal?: boolean) => Promise<void>
  readonly save: (event: FormEvent) => Promise<void>
  readonly withdraw: () => Promise<void>
  readonly patch: (value: Partial<StoredMemoryDraft>) => void
  readonly startEdit: () => void
  readonly enterAddMode: () => void
  readonly enterRequirementsMode: () => void
  readonly revealCurrentDetail: () => void
  readonly bumpDetailReveal: () => void
}

/** Memory detail reading, draft editing, save/withdraw mutations, and status feedback state machine. */
export function useMemoryEditorState({
  projectId,
  latestActions,
  activeRef,
  requestVersionRef,
  layoutRef,
  clearSourceRef,
  refreshRef,
  copy,
}: UseMemoryEditorStateParams): MemoryEditorState {
  // Visibility only: the editor, guard and request owners stay mounted at every width.
  const [pane, setPane] = useState<'list' | 'detail'>('list')
  const [scopeTargetsError, setScopeTargetsError] = useState(false)
  const [detailRevealVersion, setDetailRevealVersion] = useState(0)
  const [selectedMemoryId, setSelectedMemoryId] = useState<string>()
  const [current, setCurrent] = useState<ProjectMemory>()
  const [draft, setDraft] = useState<StoredMemoryDraft>()
  const [selection, setSelection] = useState<'memory' | 'requirements'>('memory')
  const [busy, setBusy] = useState(false)
  const [bodyRead, setBodyRead] = useState<MemoryBodyReadState>()
  const [editing, setEditing] = useState(false)
  const [notice, setNoticeText] = useState('')
  const [feedback, setFeedback] = useState<{ text: string; id: number }>()
  const feedbackSequence = useRef(0)
  const [writeUnconfirmed, setWriteUnconfirmed] = useState(false)

  const setNotice = (text: string): void => {
    setNoticeText(text)
    setFeedback(undefined)
  }

  const writeOutcome = (result: MemoryWriteResult): string => {
    if (result.kind !== 'failed' && result.kind !== 'partial') return memoryOutcome(result, copy)
    console.error('[dsh-projects]', copy('p5.panel.errorDetails'), result.message)
    return result.kind === 'failed'
      ? copy('p3.memory.writeFailed')
      : memoryOutcome({ ...result, message: '' }, copy).trim()
  }

  const writeError = (error: unknown): string => {
    console.error('[dsh-projects]', copy('p5.panel.errorDetails'), formatErrorMessage(error))
    return memoryMutationFailure(error) === undefined
      ? copy('p3.memory.writeResultUnconfirmed')
      : memoryErrorText(error, copy)
  }

  const showFeedback = (text: string): void => {
    setFeedback({ text, id: ++feedbackSequence.current })
  }

  const discard = (): void => {
    setDraft(current)
    setEditing(false)
    setWriteUnconfirmed(false)
    setScopeTargetsError(false)
  }

  const cancelEditor = (): void => {
    const owner = layoutRef.current?.editorFocusOwner(requestVersionRef.current)
    if (owner !== undefined) layoutRef.current?.scheduleEditorReturnFocus(owner, current?.id)
    setPane(current === undefined ? 'list' : 'detail')
    discard()
  }

  const read = async (id: string, reveal = true): Promise<void> => {
    const version = ++requestVersionRef.current
    // Navigation has already guarded edits; only this object's last saved body can remain during a reload.
    const retained = selection === 'memory' && selectedMemoryId === id ? current : undefined
    setSelectedMemoryId(id)
    if (reveal) setPane('detail')
    setSelection('memory')
    setBusy(true)
    setBodyRead({ status: 'loading' })
    setEditing(false)
    setDraft(retained)
    setCurrent(retained)
    clearSourceRef.current()
    setNotice('')
    setWriteUnconfirmed(false)
    setScopeTargetsError(false)
    try {
      const value = await latestActions.current.read(id)
      if (!activeRef.current || version !== requestVersionRef.current) return
      if (value === undefined) {
        setCurrent(undefined)
        setDraft(undefined)
        setBodyRead({ status: 'error', message: copy('p3.memory.removed') })
        await refreshRef.current()
        return
      }
      if (value.projectId !== projectId) throw new Error(copy('p3.memory.error.bodyProject'))
      setCurrent(value)
      setDraft(value)
      setBodyRead(undefined)
    } catch (error) {
      if (activeRef.current && version === requestVersionRef.current) {
        setBodyRead({ status: 'error', diagnostic: formatErrorMessage(error) })
      }
    } finally {
      if (activeRef.current && version === requestVersionRef.current) setBusy(false)
    }
  }

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (draft === undefined || busy) return
    if (draft.scope.kind === 'session' && draft.scope.sessionIds.length === 0) {
      setScopeTargetsError(true)
      layoutRef.current?.focusScopeTargets()
      return
    }
    const focusOwner = layoutRef.current?.editorFocusOwner(requestVersionRef.current)
    setBusy(true)
    clearSourceRef.current()
    setNotice('')
    try {
      const result = await latestActions.current.save(memoryEditInput(draft, current))
      if (!activeRef.current) return
      setWriteUnconfirmed(false)
      if (result.kind === 'saved') {
        if (result.memory.projectId !== projectId) throw new Error(copy('p3.memory.error.saveProject'))
        layoutRef.current?.scheduleEditorReturnFocusIfCurrent(focusOwner, result.memory.id)
        setCurrent(result.memory)
        setDraft(result.memory)
        setEditing(false)
        setBodyRead(undefined)
        setSelectedMemoryId(result.memory.id)
        setNotice('')
        showFeedback(writeOutcome(result))
      } else {
        setNotice(writeOutcome(result))
      }
      if (result.kind === 'partial' && result.operation === 'save') {
        try {
          const value = await latestActions.current.read(result.id)
          if (!activeRef.current) return
          if (value === undefined) {
            setBodyRead({ status: 'error', message: copy('p3.memory.removed') })
          } else {
            if (value.projectId !== projectId) throw new Error(copy('p3.memory.error.saveProject'))
            setCurrent(value)
            setSelectedMemoryId(value.id)
            setBodyRead(undefined)
            // Readback owns saved facts and concurrency metadata, never the user's editable input.
            setDraft(previous => (previous === undefined ? previous : { ...previous, sources: value.sources }))
          }
        } catch (error) {
          if (activeRef.current) setBodyRead({ status: 'error', diagnostic: formatErrorMessage(error) })
        }
      }
      await refreshRef.current()
    } catch (error) {
      if (activeRef.current) {
        setNotice(writeError(error))
        if (memoryMutationFailure(error) !== undefined) setWriteUnconfirmed(true)
      }
    } finally {
      if (activeRef.current) setBusy(false)
    }
  }

  const withdraw = async (): Promise<void> => {
    if (current === undefined || busy) return
    setPane('detail')
    setBusy(true)
    clearSourceRef.current()
    try {
      const result = await latestActions.current.withdraw(current.id, current.revision, current.generation)
      if (!activeRef.current) return
      if (result.kind === 'saved' || result.kind === 'withdrawn') {
        setNotice('')
        showFeedback(writeOutcome(result))
      } else {
        setNotice(writeOutcome(result))
      }
      setWriteUnconfirmed(false)
      if (result.kind === 'withdrawn' || (result.kind === 'partial' && result.operation === 'withdraw')) {
        setDraft(undefined)
        setCurrent(undefined)
        setSelectedMemoryId(undefined)
        setEditing(false)
        setBodyRead(undefined)
      }
      await refreshRef.current()
    } catch (error) {
      if (activeRef.current) {
        setNotice(writeError(error))
        if (memoryMutationFailure(error) !== undefined) setWriteUnconfirmed(true)
      }
    } finally {
      if (activeRef.current) setBusy(false)
    }
  }

  const patch = (value: Partial<StoredMemoryDraft>): void => {
    setDraft(previous => (previous === undefined ? previous : { ...previous, ...value }))
  }

  const startEdit = (): void => {
    layoutRef.current?.requestEditorEntryFocus()
    setPane('detail')
    setEditing(true)
    setNotice('')
  }

  const bumpDetailReveal = (): void => {
    setDetailRevealVersion(version => version + 1)
  }

  const revealCurrentDetail = (): void => {
    setPane('detail')
    bumpDetailReveal()
  }

  const enterAddMode = (): void => {
    bumpDetailReveal()
    setScopeTargetsError(false)
    requestVersionRef.current++
    setSelection('memory')
    setSelectedMemoryId(undefined)
    setPane('detail')
    setCurrent(undefined)
    setDraft(emptyMemoryDraft())
    setEditing(true)
    setBodyRead(undefined)
    setNotice('')
    clearSourceRef.current()
  }

  const enterRequirementsMode = (): void => {
    bumpDetailReveal()
    requestVersionRef.current++
    setSelection('requirements')
    setPane('detail')
    setBodyRead(undefined)
    setNotice('')
    clearSourceRef.current()
  }

  const draftDirty =
    editing && draft !== undefined && memoryDraftKey(draft) !== memoryDraftKey(current ?? emptyMemoryDraft())

  const previousSources = useMemo(() => {
    if (current === undefined || current.originSources.length === 0) return []
    const currentSourceKeys = new Set(current.sources.map(candidate => JSON.stringify(candidate)))
    return current.originSources.filter(source => !currentSourceKeys.has(JSON.stringify(source)))
  }, [current])

  const hasDestination = selection === 'requirements' || draft !== undefined || selectedMemoryId !== undefined
  const destinationTitle =
    selection === 'requirements'
      ? copy('p3.memory.requirements')
      : current?.title || draft?.title || (selectedMemoryId === undefined ? copy('p3.memory.add') : copy('p3.memory.current'))

  return {
    pane,
    setPane,
    detailRevealVersion,
    scopeTargetsError,
    setScopeTargetsError,
    selectedMemoryId,
    current,
    draft,
    selection,
    busy,
    setBusy,
    bodyRead,
    editing,
    notice,
    feedback,
    clearFeedback: () => setFeedback(undefined),
    writeUnconfirmed,
    draftDirty,
    previousSources,
    hasDestination,
    destinationTitle,
    discard,
    cancelEditor,
    read,
    save,
    withdraw,
    patch,
    startEdit,
    enterAddMode,
    enterRequirementsMode,
    revealCurrentDetail,
    bumpDetailReveal,
  }
}
