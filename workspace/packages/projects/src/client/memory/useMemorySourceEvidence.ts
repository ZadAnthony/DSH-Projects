import { useRef, useState, type MutableRefObject } from 'react'
import { formatErrorMessage, type ProjectsTranslate } from '../ui/index.ts'
import type { StoredMemorySource } from '../../memory/memory-types.ts'
import type { ProjectMemorySettingsActions } from '../../public-types.ts'
import type { MemorySourceRead } from './MemorySourceEvidence.tsx'
import type { MemoryFocusLayout } from './useMemoryFocusLayout.ts'

export interface UseMemorySourceEvidenceParams {
  readonly projectId: string
  readonly busy: boolean
  readonly setBusy: (value: boolean) => void
  readonly setPane: (value: 'list' | 'detail') => void
  readonly latestActions: MutableRefObject<ProjectMemorySettingsActions>
  readonly activeRef: MutableRefObject<boolean>
  readonly requestVersionRef: MutableRefObject<number>
  readonly layoutRef: MutableRefObject<MemoryFocusLayout | undefined>
  readonly copy: ProjectsTranslate
}

export interface MemorySourceEvidenceState {
  readonly sourceRead: MemorySourceRead | undefined
  readonly sourceRequestVersionRef: MutableRefObject<number>
  readonly clearSource: () => void
  readonly readSource: (source: StoredMemorySource) => Promise<void>
  readonly invalidateSourceRequests: () => void
}

/** Source evidence inspection, request fencing, and return-focus coordination. */
export function useMemorySourceEvidence({
  projectId,
  busy,
  setBusy,
  setPane,
  latestActions,
  activeRef,
  requestVersionRef,
  layoutRef,
  copy,
}: UseMemorySourceEvidenceParams): MemorySourceEvidenceState {
  const [sourceRead, setSourceRead] = useState<MemorySourceRead>()
  const sourceRequestVersionRef = useRef(0)

  const clearSource = (): void => {
    sourceRequestVersionRef.current++
    layoutRef.current?.clearSourceReturnFocus()
    setSourceRead(undefined)
  }

  const readSource = async (source: StoredMemorySource): Promise<void> => {
    const readSourceEvidence = latestActions.current.readSourceEvidence
    const readLegacySource = latestActions.current.readSource
    if ((readSourceEvidence === undefined && readLegacySource === undefined) || busy) return
    const version = ++sourceRequestVersionRef.current
    const selectionVersion = requestVersionRef.current
    layoutRef.current?.captureSourceReturnFocus(selectionVersion, version)
    const ownsRequest = (): boolean =>
      activeRef.current &&
      version === sourceRequestVersionRef.current &&
      selectionVersion === requestVersionRef.current
    setPane('detail')
    setBusy(true)
    setSourceRead({ source, status: 'loading' })
    try {
      if (readSourceEvidence !== undefined) {
        const value = await readSourceEvidence(source)
        if (value.projectId !== projectId) throw new Error(copy('p3.memory.error.sourceProject'))
        if (ownsRequest()) setSourceRead({ source, status: 'ready', view: value })
      } else if (readLegacySource !== undefined) {
        const value = await readLegacySource(source)
        if (ownsRequest()) setSourceRead({ source, status: 'ready', text: value })
      }
    } catch (error) {
      if (ownsRequest()) setSourceRead({ source, status: 'error', message: formatErrorMessage(error) })
    } finally {
      if (ownsRequest()) setBusy(false)
    }
  }

  return {
    sourceRead,
    sourceRequestVersionRef,
    clearSource,
    readSource,
    invalidateSourceRequests: () => {
      sourceRequestVersionRef.current++
    },
  }
}
