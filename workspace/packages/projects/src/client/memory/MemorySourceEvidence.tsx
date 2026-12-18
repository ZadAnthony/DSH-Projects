import React, { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, ErrorState, LoadingState, type ProjectsTranslate } from '../ui/index.ts'
import type { StoredMemorySource } from '../../memory/memory-types.ts'
import type {
  ProjectMemorySettingsActions,
  ProjectMemorySourceContentPage,
  ProjectMemorySourceContentRequest,
  ProjectMemorySourceView,
} from '../../public-types.ts'
import { errorText } from './memory-editor.ts'

export type MemorySourceRead =
  | { source: StoredMemorySource; status: 'loading' }
  | { source: StoredMemorySource; status: 'error'; message: string }
  | { source: StoredMemorySource; status: 'ready'; view: ProjectMemorySourceView }
  | { source: StoredMemorySource; status: 'ready'; text: string }

export interface MemorySourceEvidenceProps {
  readonly view: ProjectMemorySourceView
  readonly readContent: ProjectMemorySettingsActions['readSourceContent']
  readonly retry: () => void
  readonly copy: ProjectsTranslate
}

export function MemorySourceEvidence({ view, readContent, retry, copy }: MemorySourceEvidenceProps): ReactNode {
  const [bodyFailure, setBodyFailure] = useState<string>()
  useEffect(() => {
    if (view.diagnostic !== undefined) {
      console.error('[dsh-projects]', copy('p5.panel.errorDetails'), view.diagnostic)
    }
  }, [view.diagnostic])

  if (!view.readable) {
    return (
      <ErrorState
        inline
        title={view.reason ?? copy('p3.memory.source.unreadable')}
        retry={retry}
        retryLabel={copy('whole.memory.retrySource')}
      />
    )
  }

  const bodies: ProjectMemorySourceContentRequest[] = (view.nativeItems ?? []).flatMap(item =>
    item.isTarget && item.bodySource !== undefined ? [{ source: item.bodySource }] : [],
  )
  if (view.source?.kind === 'communication-part') {
    bodies.push({
      record: view.source.record,
      delivery_id: view.source.deliveryId,
      snapshot_version: 1,
      part_id: view.source.partId,
    })
  }

  return (
    <>
      {view.partial && (
        <p className="projects-ui__field-status" role="status">
          {copy('p3.memory.source.partial')}
        </p>
      )}
      {view.reason !== undefined && <p>{view.reason}</p>}
      {(view.limitations ?? []).map((text, index) => (
        <p key={index}>{text}</p>
      ))}
      {bodyFailure === undefined && view.text !== undefined && (
        <pre className="dsp-memory-source-text" aria-label={copy('p3.memory.source.content')}>
          {view.text}
        </pre>
      )}
      {readContent !== undefined &&
        bodies.map((content, index) => (
          <MemorySourceBody
            key={JSON.stringify(content)}
            content={content}
            read={readContent}
            label={copy('p3.memory.source.body', { number: index + 1 })}
            onStatus={setBodyFailure}
            copy={copy}
          />
        ))}
    </>
  )
}

interface MemorySourceBodyProps {
  readonly onStatus: (error: string | undefined) => void
  readonly content: ProjectMemorySourceContentRequest
  readonly read: NonNullable<ProjectMemorySettingsActions['readSourceContent']>
  readonly label: string
  readonly copy: ProjectsTranslate
}

function MemorySourceBody({ content, read, label, onStatus, copy }: MemorySourceBodyProps): ReactNode {
  const [page, setPage] = useState<ProjectMemorySourceContentPage>()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef(true)

  useEffect(() => () => { active.current = false }, [])

  const load = async (restart = false): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const request = {
        ...content,
        ...(!restart && page?.next_cursor !== undefined ? { cursor: page.next_cursor } : {}),
      }
      const value = await read(request)
      if (!active.current) return
      onStatus(undefined)
      setText(previous => (restart || page === undefined ? value.text : previous + value.text))
      setPage(value)
    } catch (caught) {
      if (active.current) {
        setText('')
        setPage(undefined)
        setError(errorText(caught))
        onStatus(errorText(caught))
      }
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return (
    <div aria-label={label}>
      <Button variant="outline" size="md" type="button" disabled={busy} onClick={() => { void load(true) }}>
        {copy('p3.memory.source.readBody', { label })}
      </Button>
      {busy && <LoadingState label={copy('whole.memory.loadingSourceBody', { label })} />}
      {page !== undefined && (
        <>
          <p>
            {copy('p3.memory.source.range', { start: page.range.start, end: page.range.end, total: page.range.total })}
            {copy(page.end_of_content ? 'p3.memory.source.end' : 'p3.memory.source.more')}
          </p>
          <pre className="dsp-memory-source-text" aria-label={copy('p3.memory.source.pageContent', { label })}>
            {text}
          </pre>
          {page.next_cursor !== undefined && (
            <Button variant="outline" size="md" type="button" disabled={busy} onClick={() => { void load() }}>
              {copy('p3.memory.source.continue', { label })}
            </Button>
          )}
        </>
      )}
      {error && (
        <ErrorState
          inline
          title={copy('whole.memory.sourceError')}
          description={copy('p3.memory.source.retryDescription')}
          diagnostic={{ label: copy('p5.panel.errorDetails'), content: error }}
          retry={busy ? undefined : () => { void load(true) }}
          retryLabel={copy('whole.memory.retrySourceBody', { label })}
        />
      )}
    </div>
  )
}
