import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import type { MemorySourceRead } from './MemorySourceEvidence.tsx'

export interface EditorFocusOwner {
  readonly from: HTMLElement
  readonly epoch: number
  readonly version: number
}

export interface MemoryFocusLayoutParams {
  readonly pane: 'list' | 'detail'
  readonly editing: boolean
  readonly busy: boolean
  readonly selection: 'memory' | 'requirements'
  readonly selectedMemoryId: string | undefined
  readonly currentId: string | undefined
  readonly sourceRead: MemorySourceRead | undefined
  readonly detailRevealVersion: number
  readonly requestVersionRef: MutableRefObject<number>
  readonly sourceRequestVersionRef: MutableRefObject<number>
}

export interface MemoryFocusLayout {
  readonly root: RefObject<HTMLElement | null>
  readonly listInvoker: MutableRefObject<HTMLElement | undefined>
  readonly editor: RefObject<HTMLFormElement | null>
  readonly scopeTargetsField: RefObject<HTMLSelectElement | null>
  readonly editorBody: RefObject<HTMLTextAreaElement | null>
  readonly addEntry: RefObject<HTMLButtonElement | null>
  readonly editEntry: RefObject<HTMLButtonElement | null>
  readonly readingTitle: RefObject<HTMLHeadingElement | null>
  readonly sourceEvidence: RefObject<HTMLElement | null>
  readonly requestEditorEntryFocus: () => void
  readonly focusScopeTargets: () => void
  readonly editorFocusOwner: (requestVersion: number) => EditorFocusOwner | undefined
  readonly scheduleEditorReturnFocus: (owner: EditorFocusOwner, memoryId?: string) => void
  readonly scheduleEditorReturnFocusIfCurrent: (owner: EditorFocusOwner | undefined, memoryId: string) => void
  readonly captureSourceReturnFocus: (selectionVersion: number, sourceVersion: number) => void
  readonly clearSourceReturnFocus: () => void
}

/** Narrow-viewport focus transfer, detail reveal scrolling, and return-focus restoration for MemorySettings. */
export function useMemoryFocusLayout({
  pane,
  editing,
  busy,
  selection,
  selectedMemoryId,
  currentId,
  sourceRead,
  detailRevealVersion,
  requestVersionRef,
  sourceRequestVersionRef,
}: MemoryFocusLayoutParams): MemoryFocusLayout {
  const root = useRef<HTMLElement>(null)
  const listInvoker = useRef<HTMLElement | undefined>(undefined)
  const editor = useRef<HTMLFormElement>(null)
  const scopeTargetsField = useRef<HTMLSelectElement>(null)
  const editorBody = useRef<HTMLTextAreaElement>(null)
  const editorEntryFocus = useRef(false)
  const addEntry = useRef<HTMLButtonElement>(null)
  const editEntry = useRef<HTMLButtonElement>(null)
  const readingTitle = useRef<HTMLHeadingElement>(null)
  const sourceEvidence = useRef<HTMLElement>(null)
  const focusEpoch = useRef(0)
  const editorReturnFocus = useRef<{ from: HTMLElement; epoch: number; version: number; memoryId?: string } | undefined>(undefined)
  const sourceReturnFocus = useRef<{ from: HTMLElement; epoch: number; version: number; sourceVersion: number } | undefined>(undefined)
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 899px)').matches === true,
  )

  useLayoutEffect(() => {
    if (detailRevealVersion === 0 || narrow) return
    const detail = root.current?.querySelector<HTMLElement>('.dsp-memory-detail')
    const body = root.current?.closest<HTMLElement>('.projects-ui__settings-body')
    if (detail === undefined || detail === null || body === undefined || body === null) return
    const detailTop = detail.getBoundingClientRect().top
    const viewport = body.getBoundingClientRect()
    // Only the accepted directory gesture reveals the destination. The later
    // body response never resets a scroll position chosen while it was pending.
    if (detailTop < viewport.top || detailTop >= viewport.bottom) {
      body.scrollTop += detailTop - viewport.top
    }
  }, [detailRevealVersion])

  useEffect(() => {
    const media = root.current?.ownerDocument.defaultView?.matchMedia?.('(max-width: 899px)')
    if (media === undefined) return
    const update = (): void => setNarrow(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useLayoutEffect(() => {
    const element = root.current
    const focused = element?.ownerDocument.activeElement as HTMLElement | null
    if (element === null || focused === null || !element.contains(focused)) return
    const list = element.querySelector<HTMLElement>('.dsp-memory-list')
    const detail = element.querySelector<HTMLElement>('.dsp-memory-detail')
    if (list === null || detail === null) return
    const hiddenPane = pane === 'detail' ? list : detail
    if (!(narrow ? hiddenPane.contains(focused) : focused.matches('.dsp-memory-back, .dsp-memory-resume'))) return
    const invoker = listInvoker.current
    const target = pane === 'detail'
      ? (narrow ? detail.querySelector<HTMLElement>('.dsp-memory-back') : detail)
      : (invoker?.isConnected && list.contains(invoker) && !invoker.matches(':disabled') && (narrow || !invoker.matches('.dsp-memory-resume'))
        ? invoker
        : list.querySelector<HTMLElement>('.dsp-memory-list-item[aria-current="true"]:not(:disabled)') ?? list.querySelector<HTMLElement>('input:not(:disabled)'))
    const destination = target ?? (pane === 'detail' ? detail : list)
    destination.focus({ preventScroll: true })
  }, [pane, narrow])

  useLayoutEffect(() => {
    if (!editing || !editorEntryFocus.current) return
    editorEntryFocus.current = false
    editorBody.current?.focus()
  }, [editing])

  useEffect(() => {
    const document = root.current?.ownerDocument
    if (document === undefined) return
    const moved = (): void => { focusEpoch.current++ }
    document.addEventListener('focusin', moved)
    document.addEventListener('pointerdown', moved, true)
    return () => {
      document.removeEventListener('focusin', moved)
      document.removeEventListener('pointerdown', moved, true)
    }
  }, [])

  useLayoutEffect(() => {
    const pending = editorReturnFocus.current
    if (pending === undefined || editing) return
    editorReturnFocus.current = undefined
    const element = root.current
    const focused = element?.ownerDocument.activeElement
    if (
      element === null ||
      focused === undefined ||
      pending.epoch !== focusEpoch.current ||
      pending.version !== requestVersionRef.current ||
      selection !== 'memory'
    ) {
      return
    }
    if (focused !== pending.from && focused !== element.ownerDocument.body && focused !== element.ownerDocument.documentElement) {
      return
    }
    const adding = pending.memoryId === undefined
    if (adding
      ? (currentId !== undefined || selectedMemoryId !== undefined || pane !== 'list')
      : (currentId !== pending.memoryId || (narrow && pane !== 'detail'))) {
      return
    }
    const target = adding ? addEntry.current : (editEntry.current?.disabled ? readingTitle.current : editEntry.current)
    target?.focus()
  }, [editing, pane, narrow, currentId, selectedMemoryId, selection, busy])

  useLayoutEffect(() => {
    const pending = sourceReturnFocus.current
    if (pending === undefined || busy) return
    sourceReturnFocus.current = undefined
    const element = root.current
    const focused = element?.ownerDocument.activeElement
    if (
      element === null ||
      pending.epoch !== focusEpoch.current ||
      pending.version !== requestVersionRef.current ||
      pending.sourceVersion !== sourceRequestVersionRef.current
    ) {
      return
    }
    if (selection !== 'memory' || (narrow && pane !== 'detail') || sourceRead === undefined || sourceRead.status === 'loading') {
      return
    }
    if (focused !== pending.from && focused !== element.ownerDocument.body && focused !== element.ownerDocument.documentElement) {
      return
    }
    sourceEvidence.current?.focus()
  }, [busy, sourceRead, pane, narrow, selection])

  return {
    root,
    listInvoker,
    editor,
    scopeTargetsField,
    editorBody,
    addEntry,
    editEntry,
    readingTitle,
    sourceEvidence,
    requestEditorEntryFocus: () => {
      editorEntryFocus.current = true
    },
    focusScopeTargets: () => {
      scopeTargetsField.current?.focus()
    },
    editorFocusOwner: (requestVersion: number) => {
      const focused = root.current?.ownerDocument.activeElement as HTMLElement | null
      return focused != null && editor.current?.contains(focused)
        ? { from: focused, epoch: focusEpoch.current, version: requestVersion }
        : undefined
    },
    scheduleEditorReturnFocus: (owner: EditorFocusOwner, memoryId?: string) => {
      editorReturnFocus.current = { ...owner, memoryId }
    },
    scheduleEditorReturnFocusIfCurrent: (owner: EditorFocusOwner | undefined, memoryId: string) => {
      if (owner !== undefined && owner.epoch === focusEpoch.current) {
        editorReturnFocus.current = { ...owner, memoryId }
      }
    },
    captureSourceReturnFocus: (selectionVersion: number, sourceVersion: number) => {
      const focused = root.current?.ownerDocument.activeElement as HTMLElement | null
      sourceReturnFocus.current =
        focused?.matches('button') &&
        root.current?.contains(focused) &&
        focused.closest('.dsp-memory-sources, .dsp-memory-evidence') !== null
          ? { from: focused, epoch: focusEpoch.current, version: selectionVersion, sourceVersion }
          : undefined
    },
    clearSourceReturnFocus: () => {
      sourceReturnFocus.current = undefined
    },
  }
}
