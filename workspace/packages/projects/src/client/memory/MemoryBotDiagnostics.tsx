import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, projectCopy, type ProjectsTranslate } from '../ui/index.ts'
import type { ProjectBackgroundBotStatus } from '../controller/types.ts'

export interface MemoryBotDiagnosticsProps {
  readonly projectId: string
  readonly readBackgroundBotStatus?: (
    projectId: string,
    signal?: AbortSignal,
  ) => Promise<ProjectBackgroundBotStatus | undefined>
  readonly retryBackgroundMemoryBot?: (
    projectId: string,
    signal?: AbortSignal,
  ) => Promise<ProjectBackgroundBotStatus | ProjectBackgroundBotStatus['memoryBot'] | void>
  readonly memoryWatchDisconnected?: boolean
  readonly translate?: ProjectsTranslate
}

export function MemoryBotDiagnostics({
  projectId,
  readBackgroundBotStatus,
  retryBackgroundMemoryBot,
  memoryWatchDisconnected = false,
  translate,
}: MemoryBotDiagnosticsProps): ReactNode {
  const copy = projectCopy(translate)
  const [status, setStatus] = useState<ProjectBackgroundBotStatus | undefined>(undefined)
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState<string | undefined>(undefined)
  const [refreshError, setRefreshError] = useState<string | undefined>(undefined)
  const mountedRef = useRef(true)
  const activeProjectIdRef = useRef(projectId)
  const requestEpochRef = useRef(0)
  const requestIdRef = useRef(0)
  const retryingRef = useRef(false)

  const refreshStatus = useCallback(async (signal?: AbortSignal) => {
    if (readBackgroundBotStatus === undefined) {
      setStatus(undefined)
      setRefreshError(undefined)
      return
    }
    const targetProjectId = projectId
    const epoch = requestEpochRef.current
    const requestId = ++requestIdRef.current
    try {
      const next = await readBackgroundBotStatus(targetProjectId, signal)
      if (
        !mountedRef.current
        || signal?.aborted
        || activeProjectIdRef.current !== targetProjectId
        || requestEpochRef.current !== epoch
        || requestId !== requestIdRef.current
      ) return
      setStatus(next)
      setRefreshError(undefined)
    } catch (error: unknown) {
      if (
        !mountedRef.current
        || signal?.aborted
        || activeProjectIdRef.current !== targetProjectId
        || requestEpochRef.current !== epoch
        || requestId !== requestIdRef.current
      ) return
      const message = error instanceof Error ? error.message : String(error)
      setRefreshError(message)
    }
  }, [projectId, readBackgroundBotStatus])

  useEffect(() => {
    mountedRef.current = true
    activeProjectIdRef.current = projectId
    requestEpochRef.current += 1
    requestIdRef.current += 1
    retryingRef.current = false
    setStatus(undefined)
    setRetrying(false)
    setRetryError(undefined)
    setRefreshError(undefined)
    if (readBackgroundBotStatus === undefined) {
      return () => {
        mountedRef.current = false
        requestEpochRef.current += 1
        retryingRef.current = false
      }
    }
    const abort = new AbortController()
    void refreshStatus(abort.signal)
    return () => {
      mountedRef.current = false
      requestEpochRef.current += 1
      retryingRef.current = false
      abort.abort()
    }
  }, [projectId, readBackgroundBotStatus, refreshStatus])

  const handleRetry = useCallback(async () => {
    if (retryBackgroundMemoryBot === undefined || retryingRef.current) return
    const targetProjectId = projectId
    const epoch = requestEpochRef.current
    retryingRef.current = true
    setRetrying(true)
    setRetryError(undefined)
    setRefreshError(undefined)
    const isCurrent = () =>
      mountedRef.current
      && activeProjectIdRef.current === targetProjectId
      && requestEpochRef.current === epoch
    try {
      const retried = await retryBackgroundMemoryBot(targetProjectId)
      if (!isCurrent()) return
      if (retried !== undefined && typeof retried === 'object' && retried !== null) {
        if ('memoryBot' in retried) {
          setStatus(retried)
        } else if ('quarantinedBatches' in retried) {
          setStatus(previous => ({
            projectId: previous?.projectId ?? targetProjectId,
            memoryBot: retried,
            sessionManager: previous?.sessionManager ?? {},
          }))
        }
      }
      await refreshStatus()
    } catch (error: unknown) {
      if (!isCurrent()) return
      const message = error instanceof Error ? error.message : String(error)
      setRetryError(message)
    } finally {
      if (activeProjectIdRef.current === targetProjectId && requestEpochRef.current === epoch) {
        retryingRef.current = false
        if (mountedRef.current) setRetrying(false)
      }
    }
  }, [projectId, refreshStatus, retryBackgroundMemoryBot])

  const quarantinedBatches = status?.memoryBot.quarantinedBatches ?? []
  const quarantinedCount = quarantinedBatches.length
  const memoryBotFailed = status?.memoryBot.lastStatus === 'failed'
  const sessionManagerFailed = status?.sessionManager.lastOutcome === 'failed'
  const hasMemoryIssue = quarantinedCount > 0 || memoryBotFailed
  const hasAnyIssue = hasMemoryIssue || sessionManagerFailed || memoryWatchDisconnected || retryError !== undefined || refreshError !== undefined

  if (!hasAnyIssue) return null

  const latestQuarantinedError = [...quarantinedBatches]
    .reverse()
    .find(batch => batch.error !== undefined && batch.error.trim() !== '')?.error
  const memoryErrorDetail = latestQuarantinedError ?? status?.memoryBot.lastError
  const sessionManagerErrorDetail = status?.sessionManager.lastError

  return (
    <div
      role="status"
      className="projects-ui__field-status projects-memory-diagnostics"
      data-memory-bot-diagnostics=""
    >
      <strong>{copy('memory.diagnostics.title')}</strong>
      {quarantinedCount > 0 && (
        <p>{copy('memory.diagnostics.quarantined', { count: quarantinedCount })}</p>
      )}
      {quarantinedCount === 0 && memoryBotFailed && (
        <p>{copy('memory.diagnostics.memoryBotFailed')}</p>
      )}
      {hasMemoryIssue && memoryErrorDetail !== undefined && memoryErrorDetail.trim() !== '' && (
        <p>{copy('memory.diagnostics.latestError', { error: memoryErrorDetail })}</p>
      )}
      {sessionManagerFailed && (
        <p>
          {copy('memory.diagnostics.sessionManagerFailed')}
          {sessionManagerErrorDetail !== undefined && sessionManagerErrorDetail.trim() !== ''
            ? ` ${copy('memory.diagnostics.latestError', { error: sessionManagerErrorDetail })}`
            : ''}
        </p>
      )}
      {memoryWatchDisconnected && (
        <p>{copy('memory.diagnostics.watchDisconnected')}</p>
      )}
      {retryError !== undefined && (
        <p>{copy('memory.diagnostics.retryFailed', { error: retryError })}</p>
      )}
      {refreshError !== undefined && (
        <p>{copy('memory.diagnostics.latestError', { error: refreshError })}</p>
      )}
      {hasMemoryIssue && retryBackgroundMemoryBot !== undefined && (
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={retrying}
          aria-busy={retrying || undefined}
          onClick={() => { void handleRetry() }}
        >
          {copy(retrying ? 'memory.diagnostics.retrying' : 'memory.diagnostics.retryButton')}
        </Button>
      )}
    </div>
  )
}
