/** Read-only diagnostic inspection and fail-closed lifecycle GC for Projects data roots. */
import { createHash } from 'node:crypto'
import { lstat, open, readdir, readFile, rmdir, unlink } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import { RECORD_FILE_NAME, safeIdentifier } from '../records/codecs-primitives.ts'
import { ownedMemberIds, parseProjectRecord, sessionCarriers } from '../records/codecs-record.ts'
import { withRootWriteLock } from '../shared/metadata-files.ts'
import {
  isSupportedStockSessionVersion,
  pathSegment,
  PROJECT_DATA_FORMAT,
  PROJECT_JOURNAL_FORMAT,
} from '../stock/persistence/codec.ts'
import { hasCode, ProjectWriterLock, syncDirectory } from '../stock/persistence/files.ts'

const JOURNAL_FILENAME = 'journal.v1.jsonl'
const DEFAULT_RETAIN_LATEST_DISPATCHES = 10
const DAY_MS = 24 * 60 * 60 * 1000
const SCAN_CHUNK_BYTES = 64 * 1024
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })
const PAYLOAD_FILE_RE = /^([0-9a-f-]{36})\.json$/
const STAGING_FILE_RE = /^\.stage-[0-9a-f-]{36}$/
const SPILL_DIR_RE = /^session-[0-9a-f]{12}$/
const FORMAT_KEYS = 'format,journalFormat,nativeVersion'

export type FormatCheckStatus = 'valid' | 'missing' | 'corrupt' | 'unsupported'

export interface FormatCheckReport {
  readonly status: FormatCheckStatus
  readonly path: string
  readonly format?: string
  readonly journalFormat?: string
  readonly nativeVersion?: string
  readonly error?: string
}

export interface ProjectDiskFootprint {
  readonly recordBytes: number
  readonly journalsBytes: number
  readonly payloadsBytes: number
  readonly attachmentsBytes: number
  readonly memoryBytes: number
  readonly schedulesBytes: number
  readonly otherBytes: number
  readonly totalBytes: number
}

export interface ReclaimablePayloadFile {
  readonly name: string
  readonly path: string
  readonly bytes: number
  readonly reason: 'orphan' | 'staging' | 'superseded-dispatch'
}

export interface CarrierInspectionReport {
  readonly carrierId: string
  readonly directory: string
  readonly journalPath: string
  readonly journalBytes: number
  readonly eventCount: number
  readonly tornTail: boolean
  readonly tornTailBytes: number
  readonly journalError?: string
  readonly totalPayloadFiles: number
  readonly totalPayloadBytes: number
  readonly orphanPayloadCount: number
  readonly orphanPayloadBytes: number
  readonly supersededDispatchCount: number
  readonly supersededDispatchBytes: number
  readonly reclaimablePayloadCount: number
  readonly reclaimablePayloadBytes: number
  readonly reclaimablePayloadFiles: readonly ReclaimablePayloadFile[]
}

export interface QuarantinedBatchSummary {
  readonly batchId: string
  readonly kind: string
  readonly quarantinedAt: string
  readonly failures: number
  readonly error?: string
}

export interface MemoryHealthReport {
  readonly botStatePresent: boolean
  readonly botStateError?: string
  readonly quarantinedBatchCount: number
  readonly latestQuarantinedErrors: readonly QuarantinedBatchSummary[]
  readonly withdrawnPresent: boolean
  readonly withdrawnEntryCount: number
  readonly withdrawnError?: string
}

export interface ProjectInspectionReport {
  readonly projectId: string
  readonly directory: string
  readonly category: 'active' | 'archived' | 'terminal'
  readonly name: string
  readonly archived: boolean
  readonly terminal: boolean
  readonly tombstoneAgeDays?: number
  readonly recordMtimeMs: number
  readonly sessionCount: number
  readonly carrierCount: number
  readonly communicationOpCount: number
  readonly footprint: ProjectDiskFootprint
  readonly memory: MemoryHealthReport
  readonly carriers: readonly CarrierInspectionReport[]
  readonly tornJournalCount: number
  readonly reclaimablePayloadCount: number
  readonly reclaimablePayloadBytes: number
}

export interface CorruptProjectReport {
  readonly projectId: string
  readonly directory: string
  readonly recordPath: string
  readonly error: string
  readonly footprint: ProjectDiskFootprint
}

export interface OrphanedSpillReport {
  readonly name: string
  readonly path: string
  readonly bytes: number
}

export type OrphanSpillSkipReason = 'corrupt-projects-present' | 'unparseable-carrier-directory'

export interface ProjectsDataDoctorTotals {
  readonly projectCount: number
  readonly activeProjectCount: number
  readonly archivedProjectCount: number
  readonly terminalTombstoneCount: number
  readonly corruptProjectCount: number
  readonly sessionCount: number
  readonly carrierCount: number
  readonly communicationOpCount: number
  readonly quarantinedBatchCount: number
  readonly tornJournalCount: number
  readonly totalBytes: number
  readonly footprint: ProjectDiskFootprint
  readonly nativeSpillsBytes: number
  readonly reclaimablePayloadCount: number
  readonly reclaimablePayloadBytes: number
  readonly orphanedSpillCount: number
  readonly orphanedSpillBytes: number
}

export interface ProjectsDataDoctorReport {
  readonly dataRoot: string
  readonly inspectedAt: string
  readonly retainLatestDispatches: number
  readonly status: 'healthy' | 'warnings' | 'corrupted'
  readonly format: FormatCheckReport
  readonly projects: readonly ProjectInspectionReport[]
  readonly corruptProjects: readonly CorruptProjectReport[]
  readonly orphanedSpills: readonly OrphanedSpillReport[]
  readonly orphanSpillCheckSkippedReason?: OrphanSpillSkipReason
  readonly totals: ProjectsDataDoctorTotals
  readonly recommendations: readonly string[]
}

export interface ProjectsDataDoctorOptions {
  readonly retainLatestDispatches?: number
  readonly nowMs?: number
}

export interface ProjectsDataGcOptions {
  readonly apply?: boolean
  readonly retainLatestDispatches?: number
  readonly tombstoneMaxAgeDays?: number
  readonly minSpillAgeMs?: number
  readonly nowMs?: number
}

export interface ProjectsDataGcPlannedItem {
  readonly category: 'orphan-payload' | 'staging-payload' | 'superseded-dispatch' | 'orphaned-spill' | 'aged-tombstone'
  readonly path: string
  readonly bytes: number
  readonly projectId?: string
  readonly carrierId?: string
}

export interface ProjectsDataGcCategorySummary {
  readonly files: number
  readonly bytes: number
}

export interface ProjectsDataGcReport {
  readonly dataRoot: string
  readonly applied: boolean
  readonly retainLatestDispatches: number
  readonly tombstoneMaxAgeDays?: number
  readonly inspection: ProjectsDataDoctorReport
  readonly plannedFiles: number
  readonly plannedBytes: number
  readonly plannedItems: readonly ProjectsDataGcPlannedItem[]
  readonly breakdown: {
    readonly orphanPayloads: ProjectsDataGcCategorySummary
    readonly stagingPayloads: ProjectsDataGcCategorySummary
    readonly supersededDispatches: ProjectsDataGcCategorySummary
    readonly orphanedSpills: ProjectsDataGcCategorySummary
    readonly agedTombstones: ProjectsDataGcCategorySummary
  }
  readonly reclaimedFiles: number
  readonly reclaimedBytes: number
  readonly reclaimedTombstoneIds: readonly string[]
  readonly skippedLockedCarriers: readonly string[]
  readonly skippedOrphanSpillReason?: OrphanSpillSkipReason
  readonly errors: readonly { readonly target: string; readonly message: string }[]
}

function emptyFootprint(): ProjectDiskFootprint {
  return {
    recordBytes: 0,
    journalsBytes: 0,
    payloadsBytes: 0,
    attachmentsBytes: 0,
    memoryBytes: 0,
    schedulesBytes: 0,
    otherBytes: 0,
    totalBytes: 0,
  }
}

function addFootprints(left: ProjectDiskFootprint, right: ProjectDiskFootprint): ProjectDiskFootprint {
  return {
    recordBytes: left.recordBytes + right.recordBytes,
    journalsBytes: left.journalsBytes + right.journalsBytes,
    payloadsBytes: left.payloadsBytes + right.payloadsBytes,
    attachmentsBytes: left.attachmentsBytes + right.attachmentsBytes,
    memoryBytes: left.memoryBytes + right.memoryBytes,
    schedulesBytes: left.schedulesBytes + right.schedulesBytes,
    otherBytes: left.otherBytes + right.otherBytes,
    totalBytes: left.totalBytes + right.totalBytes,
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function spillDirectoryName(carrierId: string): string {
  const hash = createHash('sha256').update(carrierId).digest('hex').slice(0, 12)
  return `session-${hash}`
}

function identityFromSegment(value: string): string {
  const identity = value.replace(/~([0-9A-F]{4})/g, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
  if (pathSegment(identity) !== value) throw new TypeError(`invalid encoded identity directory ${value}`)
  return identity
}

function isConversationDispatchType(type: unknown): boolean {
  return type === 'projects/request-dispatch-v2' || type === 'projects/request-dispatch'
}

function validateRetainLatest(value: number | undefined): number {
  const retain = value ?? DEFAULT_RETAIN_LATEST_DISPATCHES
  if (!Number.isSafeInteger(retain) || retain < 1) {
    throw new TypeError(`retainLatestDispatches must be a positive safe integer, got ${String(retain)}`)
  }
  return retain
}

async function measureDirectoryBytesSafe(directory: string): Promise<number> {
  let info
  try { info = await lstat(directory) }
  catch (error) { if (hasCode(error, 'ENOENT')) return 0; throw error }
  if (info.isSymbolicLink()) return 0
  if (info.isFile()) return info.size
  if (!info.isDirectory()) return 0
  let total = 0
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (hasCode(error, 'ENOENT')) return []
    throw error
  })
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const child = join(directory, entry.name)
    if (entry.isDirectory()) {
      total += await measureDirectoryBytesSafe(child)
    } else if (entry.isFile()) {
      const status = await lstat(child).catch(error => (hasCode(error, 'ENOENT') ? undefined : Promise.reject(error)))
      if (status !== undefined && status.isFile() && !status.isSymbolicLink()) total += status.size
    }
  }
  return total
}

async function measureProjectFootprint(projectDir: string): Promise<ProjectDiskFootprint> {
  let recordBytes = 0
  let journalsBytes = 0
  let payloadsBytes = 0
  let attachmentsBytes = 0
  let memoryBytes = 0
  let schedulesBytes = 0
  let otherBytes = 0

  const entries = await readdir(projectDir, { withFileTypes: true }).catch(error => {
    if (hasCode(error, 'ENOENT')) return []
    throw error
  })

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const child = join(projectDir, entry.name)
    if (entry.name === RECORD_FILE_NAME && entry.isFile()) {
      const status = await lstat(child).catch(() => undefined)
      if (status?.isFile() && !status.isSymbolicLink()) recordBytes += status.size
    } else if (entry.name === 'memory' && entry.isDirectory()) {
      memoryBytes += await measureDirectoryBytesSafe(child)
    } else if (entry.name === 'schedules' && entry.isDirectory()) {
      schedulesBytes += await measureDirectoryBytesSafe(child)
    } else if (entry.name === 'attachments' && entry.isDirectory()) {
      attachmentsBytes += await measureDirectoryBytesSafe(child)
    } else if (entry.name === 'sessions' && entry.isDirectory()) {
      const carriers = await readdir(child, { withFileTypes: true }).catch(() => [])
      for (const carrier of carriers) {
        if (carrier.isSymbolicLink()) continue
        const carrierPath = join(child, carrier.name)
        if (!carrier.isDirectory()) {
          if (carrier.isFile()) {
            const status = await lstat(carrierPath).catch(() => undefined)
            if (status?.isFile() && !status.isSymbolicLink()) otherBytes += status.size
          }
          continue
        }
        const carrierEntries = await readdir(carrierPath, { withFileTypes: true }).catch(() => [])
        for (const item of carrierEntries) {
          if (item.isSymbolicLink()) continue
          const itemPath = join(carrierPath, item.name)
          if (item.name === JOURNAL_FILENAME && item.isFile()) {
            const status = await lstat(itemPath).catch(() => undefined)
            if (status?.isFile() && !status.isSymbolicLink()) journalsBytes += status.size
          } else if (item.name === 'payloads' && item.isDirectory()) {
            payloadsBytes += await measureDirectoryBytesSafe(itemPath)
          } else if ((item.name === 'attachment-home' || item.name === 'attachments') && item.isDirectory()) {
            attachmentsBytes += await measureDirectoryBytesSafe(itemPath)
          } else if (item.isDirectory()) {
            otherBytes += await measureDirectoryBytesSafe(itemPath)
          } else if (item.isFile()) {
            const status = await lstat(itemPath).catch(() => undefined)
            if (status?.isFile() && !status.isSymbolicLink()) otherBytes += status.size
          }
        }
      }
    } else if (entry.isDirectory()) {
      otherBytes += await measureDirectoryBytesSafe(child)
    } else if (entry.isFile()) {
      const status = await lstat(child).catch(() => undefined)
      if (status?.isFile() && !status.isSymbolicLink()) otherBytes += status.size
    }
  }

  const totalBytes = recordBytes + journalsBytes + payloadsBytes + attachmentsBytes + memoryBytes + schedulesBytes + otherBytes
  return { recordBytes, journalsBytes, payloadsBytes, attachmentsBytes, memoryBytes, schedulesBytes, otherBytes, totalBytes }
}

async function inspectFormatFile(dataRoot: string): Promise<FormatCheckReport> {
  const formatPath = join(dataRoot, 'FORMAT.json')
  let info
  try { info = await lstat(formatPath) }
  catch (error) {
    if (hasCode(error, 'ENOENT')) return { status: 'missing', path: formatPath }
    return { status: 'corrupt', path: formatPath, error: errorMessage(error) }
  }
  if (!info.isFile() || info.isSymbolicLink()) {
    return { status: 'corrupt', path: formatPath, error: 'FORMAT.json is not a regular file' }
  }
  let raw: string
  try { raw = await readFile(formatPath, 'utf8') }
  catch (error) { return { status: 'corrupt', path: formatPath, error: errorMessage(error) } }
  let parsed: unknown
  try { parsed = JSON.parse(raw) }
  catch (error) { return { status: 'corrupt', path: formatPath, error: `invalid JSON: ${errorMessage(error)}` } }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { status: 'corrupt', path: formatPath, error: 'FORMAT.json root must be a JSON object' }
  }
  const obj = parsed as Record<string, unknown>
  const keys = Object.keys(obj).sort().join(',')
  const format = typeof obj.format === 'string' ? obj.format : undefined
  const journalFormat = typeof obj.journalFormat === 'string' ? obj.journalFormat : undefined
  const nativeVersion = typeof obj.nativeVersion === 'string' ? obj.nativeVersion : undefined
  if (keys !== FORMAT_KEYS || format !== PROJECT_DATA_FORMAT || journalFormat !== PROJECT_JOURNAL_FORMAT || !isSupportedStockSessionVersion(nativeVersion)) {
    return {
      status: 'unsupported',
      path: formatPath,
      ...(format === undefined ? {} : { format }),
      ...(journalFormat === undefined ? {} : { journalFormat }),
      ...(nativeVersion === undefined ? {} : { nativeVersion }),
      error: `unsupported FORMAT.json metadata (expected ${PROJECT_DATA_FORMAT} / ${PROJECT_JOURNAL_FORMAT} / 0.2.2+)`,
    }
  }
  return { status: 'valid', path: formatPath, format, journalFormat, nativeVersion }
}

async function inspectMemoryHealth(projectDir: string, projectId: string): Promise<MemoryHealthReport> {
  const memoryDir = join(projectDir, 'memory')
  let botStatePresent = false
  let botStateError: string | undefined
  let quarantinedBatchCount = 0
  const latestQuarantinedErrors: QuarantinedBatchSummary[] = []

  const botStatePath = join(memoryDir, '.bot-state.json')
  try {
    const info = await lstat(botStatePath)
    botStatePresent = true
    if (!info.isFile() || info.isSymbolicLink()) {
      botStateError = '.bot-state.json is not a regular file'
    } else {
      const parsed = JSON.parse(await readFile(botStatePath, 'utf8')) as Record<string, unknown>
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        botStateError = '.bot-state.json must be a JSON object'
      } else if (parsed.projectId !== projectId) {
        botStateError = `.bot-state.json projectId mismatch (${String(parsed.projectId)})`
      } else if (parsed.quarantinedBatches !== undefined && !Array.isArray(parsed.quarantinedBatches)) {
        botStateError = '.bot-state.json quarantinedBatches is not an array'
      } else if (Array.isArray(parsed.quarantinedBatches)) {
        quarantinedBatchCount = parsed.quarantinedBatches.length
        const recent = parsed.quarantinedBatches.slice(-5)
        for (const item of recent) {
          if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
          const row = item as Record<string, unknown>
          latestQuarantinedErrors.push({
            batchId: typeof row.batchId === 'string' ? row.batchId : 'unknown',
            kind: typeof row.kind === 'string' ? row.kind : 'unknown',
            quarantinedAt: typeof row.quarantinedAt === 'string' ? row.quarantinedAt : '',
            failures: typeof row.failures === 'number' && Number.isFinite(row.failures) ? row.failures : 0,
            ...(typeof row.error === 'string' ? { error: row.error } : {}),
          })
        }
      }
    }
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) {
      botStatePresent = true
      botStateError = errorMessage(error)
    }
  }

  let withdrawnPresent = false
  let withdrawnEntryCount = 0
  let withdrawnError: string | undefined
  const withdrawnPath = join(memoryDir, '.withdrawn.json')
  try {
    const info = await lstat(withdrawnPath)
    withdrawnPresent = true
    if (!info.isFile() || info.isSymbolicLink()) {
      withdrawnError = '.withdrawn.json is not a regular file'
    } else {
      const parsed = JSON.parse(await readFile(withdrawnPath, 'utf8')) as Record<string, unknown>
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.withdrawals)) {
        withdrawnError = '.withdrawn.json has invalid schema'
      } else if (parsed.projectId !== projectId) {
        withdrawnError = `.withdrawn.json projectId mismatch (${String(parsed.projectId)})`
      } else {
        withdrawnEntryCount = parsed.withdrawals.length
      }
    }
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) {
      withdrawnPresent = true
      withdrawnError = errorMessage(error)
    }
  }

  return {
    botStatePresent,
    ...(botStateError === undefined ? {} : { botStateError }),
    quarantinedBatchCount,
    latestQuarantinedErrors,
    withdrawnPresent,
    withdrawnEntryCount,
    ...(withdrawnError === undefined ? {} : { withdrawnError }),
  }
}

interface JournalPayloadSummary {
  readonly journalBytes: number
  readonly eventCount: number
  readonly tornTail: boolean
  readonly tornTailBytes: number
  readonly journalError?: string
  readonly retainedPayloadIds: ReadonlySet<string>
  readonly supersededDispatchIds: ReadonlySet<string>
}

async function scanCarrierJournalLightweight(journalPath: string, retainLatestDispatches: number): Promise<JournalPayloadSummary> {
  let info
  try { info = await lstat(journalPath) }
  catch (error) {
    return {
      journalBytes: 0,
      eventCount: 0,
      tornTail: false,
      tornTailBytes: 0,
      journalError: hasCode(error, 'ENOENT') ? 'journal.v1.jsonl missing' : errorMessage(error),
      retainedPayloadIds: new Set(),
      supersededDispatchIds: new Set(),
    }
  }
  if (!info.isFile() || info.isSymbolicLink()) {
    return {
      journalBytes: 0,
      eventCount: 0,
      tornTail: false,
      tornTailBytes: 0,
      journalError: 'journal.v1.jsonl is not a regular file',
      retainedPayloadIds: new Set(),
      supersededDispatchIds: new Set(),
    }
  }

  const journalBytes = info.size
  const retainedPayloadIds = new Set<string>()
  const dispatches: Array<{ readonly payloadId: string; readonly introducesDelivery: boolean }> = []
  const seenDeliveryIds = new Set<string>()
  let eventCount = 0
  let lineNumber = 0
  let journalError: string | undefined

  const processLine = (rawLine: Buffer): void => {
    lineNumber++
    let parsed: unknown
    try {
      parsed = JSON.parse(UTF8_DECODER.decode(rawLine))
    } catch (error) {
      if (journalError === undefined) journalError = `line ${lineNumber}: ${errorMessage(error)}`
      return
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (journalError === undefined) journalError = `line ${lineNumber}: expected JSON object`
      return
    }
    if (lineNumber === 1) {
      // Header line
      return
    }
    eventCount++
    const event = parsed as Record<string, unknown>
    const data = event.data as Record<string, unknown> | undefined
    const payload = data?.payload as Record<string, unknown> | undefined
    if (payload?.kind !== 'projects-payload' || typeof payload.id !== 'string') return
    if (!isConversationDispatchType(event.type)) {
      retainedPayloadIds.add(payload.id)
      return
    }
    const facts = data?.facts as { deliveries?: readonly { id?: unknown }[] } | undefined
    let introducesDelivery = false
    if (Array.isArray(facts?.deliveries)) {
      for (const row of facts.deliveries) {
        if (typeof row?.id === 'string' && !seenDeliveryIds.has(row.id)) {
          seenDeliveryIds.add(row.id)
          introducesDelivery = true
        }
      }
    }
    dispatches.push({ payloadId: payload.id, introducesDelivery })
  }

  let remainder: Buffer = Buffer.alloc(0)
  let file
  try {
    file = await open(journalPath, 'r')
    const chunk = Buffer.allocUnsafe(SCAN_CHUNK_BYTES)
    let position = 0
    while (position < journalBytes) {
      const toRead = Math.min(chunk.length, journalBytes - position)
      const { bytesRead } = await file.read(chunk, 0, toRead, position)
      if (bytesRead <= 0) break
      position += bytesRead
      const slice = chunk.subarray(0, bytesRead)
      let start = 0
      while (start < slice.length) {
        const nl = slice.indexOf(0x0a, start)
        if (nl === -1) {
          const piece = slice.subarray(start)
          remainder = remainder.length === 0 ? Buffer.from(piece) : Buffer.concat([remainder, piece])
          break
        }
        const piece = slice.subarray(start, nl)
        const line = remainder.length === 0 ? piece : Buffer.concat([remainder, piece])
        remainder = Buffer.alloc(0)
        processLine(line)
        start = nl + 1
      }
    }
  } catch (error) {
    if (journalError === undefined) journalError = errorMessage(error)
  } finally {
    await file?.close()
  }

  const tornTail = journalBytes > 0 && remainder.length > 0
  const tornTailBytes = tornTail ? remainder.length : 0

  if (lineNumber === 0 && journalError === undefined) {
    journalError = 'journal.v1.jsonl has no committed header line'
  }

  const supersededDispatchIds = new Set<string>()
  if (journalError === undefined) {
    const retainFrom = Math.max(0, dispatches.length - retainLatestDispatches)
    for (let index = 0; index < dispatches.length; index++) {
      const entry = dispatches[index]!
      if (index >= retainFrom || entry.introducesDelivery) {
        retainedPayloadIds.add(entry.payloadId)
      } else {
        supersededDispatchIds.add(entry.payloadId)
      }
    }
    for (const retained of retainedPayloadIds) supersededDispatchIds.delete(retained)
  }

  return {
    journalBytes,
    eventCount,
    tornTail,
    tornTailBytes,
    ...(journalError === undefined ? {} : { journalError }),
    retainedPayloadIds,
    supersededDispatchIds,
  }
}

async function inspectCarrierDirectory(
  carrierId: string,
  carrierDir: string,
  retainLatestDispatches: number,
): Promise<CarrierInspectionReport> {
  const journalPath = join(carrierDir, JOURNAL_FILENAME)
  const journal = await scanCarrierJournalLightweight(journalPath, retainLatestDispatches)
  const payloadsDir = join(carrierDir, 'payloads')

  let totalPayloadFiles = 0
  let totalPayloadBytes = 0
  let orphanPayloadCount = 0
  let orphanPayloadBytes = 0
  let supersededDispatchCount = 0
  let supersededDispatchBytes = 0
  const reclaimablePayloadFiles: ReclaimablePayloadFile[] = []

  const payloadEntries = await readdir(payloadsDir, { withFileTypes: true }).catch(error => {
    if (hasCode(error, 'ENOENT')) return []
    throw error
  })
  payloadEntries.sort((a, b) => a.name.localeCompare(b.name))

  for (const entry of payloadEntries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    const filePath = join(payloadsDir, entry.name)
    const status = await lstat(filePath).catch(error => (hasCode(error, 'ENOENT') ? undefined : Promise.reject(error)))
    if (status === undefined || !status.isFile() || status.isSymbolicLink()) continue
    totalPayloadFiles++
    totalPayloadBytes += status.size

    // Fail-closed: if the journal could not be cleanly scanned, never mark any payload reclaimable.
    if (journal.journalError !== undefined) continue

    if (STAGING_FILE_RE.test(entry.name)) {
      orphanPayloadCount++
      orphanPayloadBytes += status.size
      reclaimablePayloadFiles.push({ name: entry.name, path: filePath, bytes: status.size, reason: 'staging' })
      continue
    }
    const payloadMatch = PAYLOAD_FILE_RE.exec(entry.name)
    if (payloadMatch === null) continue
    const payloadId = payloadMatch[1]!
    if (journal.retainedPayloadIds.has(payloadId)) continue
    if (journal.supersededDispatchIds.has(payloadId)) {
      supersededDispatchCount++
      supersededDispatchBytes += status.size
      reclaimablePayloadFiles.push({ name: entry.name, path: filePath, bytes: status.size, reason: 'superseded-dispatch' })
    } else {
      orphanPayloadCount++
      orphanPayloadBytes += status.size
      reclaimablePayloadFiles.push({ name: entry.name, path: filePath, bytes: status.size, reason: 'orphan' })
    }
  }

  return {
    carrierId,
    directory: carrierDir,
    journalPath,
    journalBytes: journal.journalBytes,
    eventCount: journal.eventCount,
    tornTail: journal.tornTail,
    tornTailBytes: journal.tornTailBytes,
    ...(journal.journalError === undefined ? {} : { journalError: journal.journalError }),
    totalPayloadFiles,
    totalPayloadBytes,
    orphanPayloadCount,
    orphanPayloadBytes,
    supersededDispatchCount,
    supersededDispatchBytes,
    reclaimablePayloadCount: reclaimablePayloadFiles.length,
    reclaimablePayloadBytes: orphanPayloadBytes + supersededDispatchBytes,
    reclaimablePayloadFiles,
  }
}

/**
 * Perform a strictly read-only inspection of a Projects data root.
 * Performs ZERO writes, ZERO unlinks, and ZERO lock mutations.
 */
export async function inspectProjectsDataRoot(
  dataRoot: string,
  options: ProjectsDataDoctorOptions = {},
): Promise<ProjectsDataDoctorReport> {
  const resolvedRoot = resolve(dataRoot)
  const retainLatestDispatches = validateRetainLatest(options.retainLatestDispatches)
  const nowMs = options.nowMs ?? Date.now()

  const rootEntries = await readdir(resolvedRoot).catch(error => {
    if (hasCode(error, 'ENOENT')) return []
    throw error
  })
  const dataRootHasEntries = rootEntries.some(entry => !entry.startsWith('.projects-format-'))

  const format = await inspectFormatFile(resolvedRoot)

  const projectsRoot = join(resolvedRoot, 'projects')
  const projectDirEntries = await readdir(projectsRoot, { withFileTypes: true }).catch(error => {
    if (hasCode(error, 'ENOENT')) return []
    throw error
  })
  const projectDirs = projectDirEntries
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
    .map(entry => entry.name)
    .sort()

  const projects: ProjectInspectionReport[] = []
  const corruptProjects: CorruptProjectReport[] = []
  const knownSpillDirNames = new Set<string>()
  let hasUnparseableCarrierDir = false

  for (const dirName of projectDirs) {
    const projectDir = join(projectsRoot, dirName)
    const recordPath = join(projectDir, RECORD_FILE_NAME)
    const footprint = await measureProjectFootprint(projectDir)

    let parsedRecordRead
    let recordMtimeMs = 0
    try {
      safeIdentifier(dirName, 'project id')
      const recordInfo = await lstat(recordPath)
      if (!recordInfo.isFile() || recordInfo.isSymbolicLink()) {
        throw new Error('record.json is not a regular file')
      }
      recordMtimeMs = recordInfo.mtimeMs
      const rawText = await readFile(recordPath, 'utf8')
      const rawJson = JSON.parse(rawText) as unknown
      parsedRecordRead = parseProjectRecord(rawJson, dirName)
    } catch (error) {
      corruptProjects.push({
        projectId: dirName,
        directory: projectDir,
        recordPath,
        error: errorMessage(error),
        footprint,
      })
      continue
    }

    const record = parsedRecordRead.record
    const terminal = record.terminal === true
    const archived = !terminal && record.project.archived === true
    const category = terminal ? 'terminal' : archived ? 'archived' : 'active'
    const tombstoneAgeDays = terminal ? Math.max(0, (nowMs - recordMtimeMs) / DAY_MS) : undefined

    const knownProjectCarrierIds = new Set<string>()
    for (const session of record.sessions) {
      for (const carrier of sessionCarriers(session)) {
        knownProjectCarrierIds.add(carrier.hostSessionId)
        knownSpillDirNames.add(spillDirectoryName(carrier.hostSessionId))
      }
      for (const memberId of ownedMemberIds(session)) {
        knownSpillDirNames.add(spillDirectoryName(memberId))
      }
      for (const prep of session.mainPreparations ?? []) {
        knownSpillDirNames.add(spillDirectoryName(prep.toHostSessionId))
        if (prep.sourceLifecycle !== undefined && prep.sourceLifecycle.kind !== 'available') {
          for (const member of prep.sourceLifecycle.ownedDeletion?.members ?? []) {
            knownSpillDirNames.add(spillDirectoryName(String(member.header.id)))
          }
        }
      }
    }

    const memory = await inspectMemoryHealth(projectDir, record.project.id)

    const sessionsDir = join(projectDir, 'sessions')
    const physicalCarrierEntries = await readdir(sessionsDir, { withFileTypes: true }).catch(error => {
      if (hasCode(error, 'ENOENT')) return []
      throw error
    })
    physicalCarrierEntries.sort((a, b) => a.name.localeCompare(b.name))

    const carriers: CarrierInspectionReport[] = []
    for (const entry of physicalCarrierEntries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      let carrierId: string
      try {
        carrierId = identityFromSegment(entry.name)
      } catch {
        hasUnparseableCarrierDir = true
        continue
      }
      knownProjectCarrierIds.add(carrierId)
      knownSpillDirNames.add(spillDirectoryName(carrierId))
      carriers.push(await inspectCarrierDirectory(carrierId, join(sessionsDir, entry.name), retainLatestDispatches))
    }

    const tornJournalCount = carriers.filter(carrier => carrier.tornTail).length
    const reclaimablePayloadCount = carriers.reduce((sum, carrier) => sum + carrier.reclaimablePayloadCount, 0)
    const reclaimablePayloadBytes = carriers.reduce((sum, carrier) => sum + carrier.reclaimablePayloadBytes, 0)

    projects.push({
      projectId: record.project.id,
      directory: projectDir,
      category,
      name: record.project.name,
      archived,
      terminal,
      ...(tombstoneAgeDays === undefined ? {} : { tombstoneAgeDays }),
      recordMtimeMs,
      sessionCount: record.sessions.length,
      carrierCount: knownProjectCarrierIds.size,
      communicationOpCount: record.communicationOperations?.operations.length ?? 0,
      footprint,
      memory,
      carriers,
      tornJournalCount,
      reclaimablePayloadCount,
      reclaimablePayloadBytes,
    })
  }

  // Inspect native-spills/session-*
  const spillsRoot = join(resolvedRoot, 'native-spills')
  const nativeSpillsBytes = await measureDirectoryBytesSafe(spillsRoot)
  const orphanedSpills: OrphanedSpillReport[] = []
  let orphanSpillCheckSkippedReason: OrphanSpillSkipReason | undefined

  if (corruptProjects.length > 0) {
    orphanSpillCheckSkippedReason = 'corrupt-projects-present'
  } else if (hasUnparseableCarrierDir) {
    orphanSpillCheckSkippedReason = 'unparseable-carrier-directory'
  } else {
    const spillsRootInfo = await lstat(spillsRoot).catch(error => (hasCode(error, 'ENOENT') ? undefined : Promise.reject(error)))
    if (spillsRootInfo !== undefined && spillsRootInfo.isDirectory() && !spillsRootInfo.isSymbolicLink()) {
      const spillEntries = await readdir(spillsRoot, { withFileTypes: true })
      spillEntries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of spillEntries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue
        if (!SPILL_DIR_RE.test(entry.name)) continue
        if (knownSpillDirNames.has(entry.name)) continue
        const spillPath = join(spillsRoot, entry.name)
        const bytes = await measureDirectoryBytesSafe(spillPath)
        orphanedSpills.push({ name: entry.name, path: spillPath, bytes })
      }
    }
  }

  // Aggregate totals
  let totalFootprint = emptyFootprint()
  let activeProjectCount = 0
  let archivedProjectCount = 0
  let terminalTombstoneCount = 0
  let sessionCount = 0
  let carrierCount = 0
  let communicationOpCount = 0
  let quarantinedBatchCount = 0
  let tornJournalCount = 0
  let reclaimablePayloadCount = 0
  let reclaimablePayloadBytes = 0
  let hasMemoryIssues = false
  let hasCarrierJournalErrors = false

  for (const project of projects) {
    totalFootprint = addFootprints(totalFootprint, project.footprint)
    if (project.category === 'active') activeProjectCount++
    else if (project.category === 'archived') archivedProjectCount++
    else terminalTombstoneCount++
    sessionCount += project.sessionCount
    carrierCount += project.carrierCount
    communicationOpCount += project.communicationOpCount
    quarantinedBatchCount += project.memory.quarantinedBatchCount
    tornJournalCount += project.tornJournalCount
    reclaimablePayloadCount += project.reclaimablePayloadCount
    reclaimablePayloadBytes += project.reclaimablePayloadBytes
    if (project.memory.botStateError !== undefined || project.memory.withdrawnError !== undefined) hasMemoryIssues = true
    if (project.carriers.some(carrier => carrier.journalError !== undefined)) hasCarrierJournalErrors = true
  }
  for (const corrupt of corruptProjects) {
    totalFootprint = addFootprints(totalFootprint, corrupt.footprint)
  }

  const orphanedSpillBytes = orphanedSpills.reduce((sum, item) => sum + item.bytes, 0)
  const totals: ProjectsDataDoctorTotals = {
    projectCount: projects.length + corruptProjects.length,
    activeProjectCount,
    archivedProjectCount,
    terminalTombstoneCount,
    corruptProjectCount: corruptProjects.length,
    sessionCount,
    carrierCount,
    communicationOpCount,
    quarantinedBatchCount,
    tornJournalCount,
    totalBytes: totalFootprint.totalBytes + nativeSpillsBytes,
    footprint: totalFootprint,
    nativeSpillsBytes,
    reclaimablePayloadCount,
    reclaimablePayloadBytes,
    orphanedSpillCount: orphanedSpills.length,
    orphanedSpillBytes,
  }

  const formatInvalid = format.status === 'corrupt'
    || format.status === 'unsupported'
    || (format.status === 'missing' && dataRootHasEntries)

  const status: ProjectsDataDoctorReport['status'] =
    formatInvalid || corruptProjects.length > 0
      ? 'corrupted'
      : format.status === 'missing'
          || tornJournalCount > 0
          || quarantinedBatchCount > 0
          || hasMemoryIssues
          || hasCarrierJournalErrors
          || reclaimablePayloadCount > 0
          || orphanedSpills.length > 0
          || terminalTombstoneCount > 0
        ? 'warnings'
        : 'healthy'

  const recommendations: string[] = []
  if (format.status === 'corrupt' || format.status === 'unsupported') {
    recommendations.push(`FORMAT.json is ${format.status} (${format.error ?? 'invalid metadata'}); inspect before writing to this data root.`)
  } else if (format.status === 'missing' && dataRootHasEntries) {
    recommendations.push('Data root is non-empty but FORMAT.json is missing; verify data root path or restore FORMAT.json before startup.')
  } else if (format.status === 'missing') {
    recommendations.push('Data root has not been initialized yet (FORMAT.json missing).')
  }
  if (corruptProjects.length > 0) {
    recommendations.push(`${corruptProjects.length} project record(s) failed schema validation; inspect corruptProjects and repair/quarantine manually. Orphan spill pruning is disabled fail-closed until resolved.`)
  }
  if (tornJournalCount > 0) {
    recommendations.push(`${tornJournalCount} carrier journal(s) have an uncommitted torn physical tail; normal writer open will truncate or recover cleanly.`)
  }
  if (quarantinedBatchCount > 0) {
    recommendations.push(`${quarantinedBatchCount} quarantined Memory Bot batch(es) found across projects; review latestQuarantinedErrors for root cause.`)
  }
  if (reclaimablePayloadCount > 0) {
    recommendations.push(`${reclaimablePayloadCount} reclaimable payload file(s) (${formatBytes(reclaimablePayloadBytes)}) can be pruned with: npm run doctor -- --gc --apply`)
  }
  if (orphanedSpills.length > 0) {
    recommendations.push(`${orphanedSpills.length} orphaned native-spills director(ies) (${formatBytes(orphanedSpillBytes)}) can be pruned with: npm run doctor -- --gc --apply`)
  }
  if (terminalTombstoneCount > 0) {
    recommendations.push(`${terminalTombstoneCount} terminal tombstone project record(s) retained; optionally prune aged tombstones with --gc --apply --prune-tombstones-days <D>.`)
  }

  return {
    dataRoot: resolvedRoot,
    inspectedAt: new Date(nowMs).toISOString(),
    retainLatestDispatches,
    status,
    format,
    projects,
    corruptProjects,
    orphanedSpills,
    ...(orphanSpillCheckSkippedReason === undefined ? {} : { orphanSpillCheckSkippedReason }),
    totals,
    recommendations,
  }
}

async function removeTreeSafe(targetPath: string): Promise<{ files: number; bytes: number }> {
  let info
  try { info = await lstat(targetPath) }
  catch (error) { if (hasCode(error, 'ENOENT')) return { files: 0, bytes: 0 }; throw error }
  if (info.isSymbolicLink()) {
    await unlink(targetPath)
    return { files: 1, bytes: 0 }
  }
  if (info.isDirectory()) {
    let files = 0
    let bytes = 0
    const entries = await readdir(targetPath)
    for (const name of entries) {
      const removed = await removeTreeSafe(join(targetPath, name))
      files += removed.files
      bytes += removed.bytes
    }
    await rmdir(targetPath)
    return { files, bytes }
  }
  await unlink(targetPath)
  return { files: 1, bytes: info.size }
}

function isLockContentionError(error: unknown): boolean {
  return error instanceof SessionAlreadyOwnedError || hasCode(error, 'EAGAIN') || hasCode(error, 'EWOULDBLOCK')
}

async function collectKnownSpillDirNames(projectsRoot: string): Promise<{
  readonly knownSpillDirNames: ReadonlySet<string>
  readonly skipReason?: OrphanSpillSkipReason
}> {
  const knownSpillDirNames = new Set<string>()
  const entries = await readdir(projectsRoot, { withFileTypes: true }).catch(error => {
    if (hasCode(error, 'ENOENT')) return []
    throw error
  })
  const projectDirs = entries
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
    .map(entry => entry.name)
    .sort()

  for (const dirName of projectDirs) {
    const projectDir = join(projectsRoot, dirName)
    const recordPath = join(projectDir, RECORD_FILE_NAME)
    let parsedRecordRead
    try {
      safeIdentifier(dirName, 'project id')
      const recordInfo = await lstat(recordPath)
      if (!recordInfo.isFile() || recordInfo.isSymbolicLink()) {
        return { knownSpillDirNames, skipReason: 'corrupt-projects-present' }
      }
      const rawJson = JSON.parse(await readFile(recordPath, 'utf8')) as unknown
      parsedRecordRead = parseProjectRecord(rawJson, dirName)
    } catch {
      return { knownSpillDirNames, skipReason: 'corrupt-projects-present' }
    }

    const record = parsedRecordRead.record
    for (const session of record.sessions) {
      for (const carrier of sessionCarriers(session)) {
        knownSpillDirNames.add(spillDirectoryName(carrier.hostSessionId))
      }
      for (const memberId of ownedMemberIds(session)) {
        knownSpillDirNames.add(spillDirectoryName(memberId))
      }
      for (const prep of session.mainPreparations ?? []) {
        knownSpillDirNames.add(spillDirectoryName(prep.toHostSessionId))
        if (prep.sourceLifecycle !== undefined && prep.sourceLifecycle.kind !== 'available') {
          for (const member of prep.sourceLifecycle.ownedDeletion?.members ?? []) {
            knownSpillDirNames.add(spillDirectoryName(String(member.header.id)))
          }
        }
      }
    }

    const sessionsDir = join(projectDir, 'sessions')
    const physicalCarrierEntries = await readdir(sessionsDir, { withFileTypes: true }).catch(error => {
      if (hasCode(error, 'ENOENT')) return []
      throw error
    })
    for (const entry of physicalCarrierEntries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      let carrierId: string
      try {
        carrierId = identityFromSegment(entry.name)
      } catch {
        return { knownSpillDirNames, skipReason: 'unparseable-carrier-directory' }
      }
      knownSpillDirNames.add(spillDirectoryName(carrierId))
    }
  }
  return { knownSpillDirNames }
}

/**
 * Run fail-closed data lifecycle garbage collection on a Projects data root.
 * Defaults to dry-run (`apply: false`) with zero disk mutations.
 */
export async function runProjectsDataGc(
  dataRoot: string,
  options: ProjectsDataGcOptions = {},
): Promise<ProjectsDataGcReport> {
  const resolvedRoot = resolve(dataRoot)
  const apply = options.apply === true
  const retainLatestDispatches = validateRetainLatest(options.retainLatestDispatches)
  const tombstoneMaxAgeDays = options.tombstoneMaxAgeDays
  if (tombstoneMaxAgeDays !== undefined && (!Number.isFinite(tombstoneMaxAgeDays) || tombstoneMaxAgeDays <= 0)) {
    throw new TypeError(`tombstoneMaxAgeDays must be a positive finite number, got ${String(tombstoneMaxAgeDays)}`)
  }
  const minSpillAgeMs = options.minSpillAgeMs
  if (minSpillAgeMs !== undefined && (!Number.isFinite(minSpillAgeMs) || minSpillAgeMs < 0)) {
    throw new TypeError(`minSpillAgeMs must be a non-negative finite number, got ${String(minSpillAgeMs)}`)
  }
  const nowMs = options.nowMs ?? Date.now()

  const inspection = await inspectProjectsDataRoot(resolvedRoot, { retainLatestDispatches, nowMs })

  const plannedItems: ProjectsDataGcPlannedItem[] = []
  const orphanPayloads = { files: 0, bytes: 0 }
  const stagingPayloads = { files: 0, bytes: 0 }
  const supersededDispatches = { files: 0, bytes: 0 }
  const orphanedSpillsSummary = { files: 0, bytes: 0 }
  const agedTombstones = { files: 0, bytes: 0 }

  const candidateCarriers: Array<{ readonly projectId: string; readonly carrier: CarrierInspectionReport }> = []
  for (const project of inspection.projects) {
    for (const carrier of project.carriers) {
      if (carrier.reclaimablePayloadFiles.length === 0) continue
      candidateCarriers.push({ projectId: project.projectId, carrier })
      for (const file of carrier.reclaimablePayloadFiles) {
        const category = file.reason === 'staging'
          ? 'staging-payload'
          : file.reason === 'superseded-dispatch'
            ? 'superseded-dispatch'
            : 'orphan-payload'
        plannedItems.push({
          category,
          path: file.path,
          bytes: file.bytes,
          projectId: project.projectId,
          carrierId: carrier.carrierId,
        })
        if (category === 'staging-payload') { stagingPayloads.files++; stagingPayloads.bytes += file.bytes }
        else if (category === 'superseded-dispatch') { supersededDispatches.files++; supersededDispatches.bytes += file.bytes }
        else { orphanPayloads.files++; orphanPayloads.bytes += file.bytes }
      }
    }
  }

  const canPruneSpills = inspection.corruptProjects.length === 0 && inspection.orphanSpillCheckSkippedReason === undefined
  const candidateSpills = canPruneSpills ? inspection.orphanedSpills : []
  for (const spill of candidateSpills) {
    plannedItems.push({ category: 'orphaned-spill', path: spill.path, bytes: spill.bytes })
    orphanedSpillsSummary.files++
    orphanedSpillsSummary.bytes += spill.bytes
  }

  const candidateTombstones: ProjectInspectionReport[] = []
  if (tombstoneMaxAgeDays !== undefined) {
    for (const project of inspection.projects) {
      if (project.terminal === true && project.tombstoneAgeDays !== undefined && project.tombstoneAgeDays > tombstoneMaxAgeDays) {
        candidateTombstones.push(project)
        plannedItems.push({
          category: 'aged-tombstone',
          path: project.directory,
          bytes: project.footprint.totalBytes,
          projectId: project.projectId,
        })
        agedTombstones.files++
        agedTombstones.bytes += project.footprint.totalBytes
      }
    }
  }

  const plannedFiles = plannedItems.length
  const plannedBytes = plannedItems.reduce((sum, item) => sum + item.bytes, 0)
  const breakdown = {
    orphanPayloads,
    stagingPayloads,
    supersededDispatches,
    orphanedSpills: orphanedSpillsSummary,
    agedTombstones,
  }

  if (!apply) {
    return {
      dataRoot: resolvedRoot,
      applied: false,
      retainLatestDispatches,
      ...(tombstoneMaxAgeDays === undefined ? {} : { tombstoneMaxAgeDays }),
      inspection,
      plannedFiles,
      plannedBytes,
      plannedItems,
      breakdown,
      reclaimedFiles: 0,
      reclaimedBytes: 0,
      reclaimedTombstoneIds: [],
      skippedLockedCarriers: [],
      ...(inspection.orphanSpillCheckSkippedReason === undefined ? {} : { skippedOrphanSpillReason: inspection.orphanSpillCheckSkippedReason }),
      errors: [],
    }
  }

  let reclaimedFiles = 0
  let reclaimedBytes = 0
  const reclaimedTombstoneIds: string[] = []
  const skippedLockedCarriers: string[] = []
  const errors: { readonly target: string; readonly message: string }[] = []

  // Phase A: Reclaim carrier payloads under non-blocking exclusive ProjectWriterLock.
  for (const { carrier } of candidateCarriers) {
    let lock: ProjectWriterLock
    try {
      lock = await ProjectWriterLock.acquire(resolvedRoot, SessionId(carrier.carrierId))
    } catch (error) {
      if (isLockContentionError(error)) {
        skippedLockedCarriers.push(carrier.carrierId)
        continue
      }
      errors.push({ target: carrier.directory, message: errorMessage(error) })
      continue
    }

    try {
      await lock.assertOwned()
      // Re-scan under lock so concurrent writes prior to lock acquisition are never lost.
      const fresh = await inspectCarrierDirectory(carrier.carrierId, carrier.directory, retainLatestDispatches)
      if (fresh.journalError !== undefined) {
        errors.push({ target: carrier.journalPath, message: `Skipped payload GC under lock: ${fresh.journalError}` })
        continue
      }
      let unlinkedInCarrier = 0
      for (const item of fresh.reclaimablePayloadFiles) {
        await lock.assertOwned()
        const status = await lstat(item.path).catch(error => (hasCode(error, 'ENOENT') ? undefined : Promise.reject(error)))
        if (status === undefined || !status.isFile() || status.isSymbolicLink()) continue
        try {
          await unlink(item.path)
          unlinkedInCarrier++
          reclaimedFiles++
          reclaimedBytes += status.size
        } catch (error) {
          if (!hasCode(error, 'ENOENT')) errors.push({ target: item.path, message: errorMessage(error) })
        }
      }
      if (unlinkedInCarrier > 0) {
        await syncDirectory(join(carrier.directory, 'payloads'))
      }
    } catch (error) {
      errors.push({ target: carrier.directory, message: errorMessage(error) })
    } finally {
      await lock.close().catch(() => {})
    }
  }

  // Phase B: Reclaim orphaned native-spills/session-* under root metadata write lock
  // and re-verify known spill owners inside the lock to eliminate TOCTOU races with live DSH.
  let skippedOrphanSpillReason: OrphanSpillSkipReason | undefined = inspection.orphanSpillCheckSkippedReason
  if (canPruneSpills && candidateSpills.length > 0) {
    const spillsRoot = join(resolvedRoot, 'native-spills')
    const projectsRoot = join(resolvedRoot, 'projects')
    try {
      await withRootWriteLock({ root: projectsRoot, anchor: '.metadata.lock' }, async scope => {
        await scope.assertCurrent()
        const fresh = await collectKnownSpillDirNames(projectsRoot)
        if (fresh.skipReason !== undefined) {
          skippedOrphanSpillReason = fresh.skipReason
          return
        }
        const rootInfo = await lstat(spillsRoot)
        if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return
        let removedSpills = 0
        for (const spill of candidateSpills) {
          await scope.assertCurrent()
          const spillName = basename(spill.path)
          if (!SPILL_DIR_RE.test(spillName)) continue
          if (fresh.knownSpillDirNames.has(spillName)) continue
          try {
            const info = await lstat(spill.path)
            if (!info.isDirectory() || info.isSymbolicLink()) continue
            if (minSpillAgeMs !== undefined && nowMs - info.mtimeMs < minSpillAgeMs) continue
            await scope.assertCurrent()
            const removed = await removeTreeSafe(spill.path)
            removedSpills++
            reclaimedFiles += Math.max(1, removed.files)
            reclaimedBytes += removed.bytes
          } catch (error) {
            if (!hasCode(error, 'ENOENT')) errors.push({ target: spill.path, message: errorMessage(error) })
          }
        }
        if (removedSpills > 0) await syncDirectory(spillsRoot)
      })
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) errors.push({ target: spillsRoot, message: errorMessage(error) })
    }
  }

  // Phase C: Reclaim explicitly opted-in aged terminal: true tombstones under root metadata lock.
  if (tombstoneMaxAgeDays !== undefined && candidateTombstones.length > 0) {
    const projectsRoot = join(resolvedRoot, 'projects')
    try {
      await withRootWriteLock({ root: projectsRoot, anchor: '.metadata.lock' }, async scope => {
        let removedTombstones = 0
        for (const candidate of candidateTombstones) {
          await scope.assertCurrent()
          const dirPath = candidate.directory
          const recordPath = join(dirPath, RECORD_FILE_NAME)
          try {
            const dirInfo = await lstat(dirPath)
            if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) continue
            const recInfo = await lstat(recordPath)
            if (!recInfo.isFile() || recInfo.isSymbolicLink()) continue
            const ageDays = Math.max(0, (nowMs - recInfo.mtimeMs) / DAY_MS)
            if (ageDays <= tombstoneMaxAgeDays) continue
            const raw = JSON.parse(await readFile(recordPath, 'utf8')) as unknown
            const verified = parseProjectRecord(raw, candidate.projectId)
            if (verified.record.terminal !== true) continue
            await scope.assertCurrent()
            const removed = await removeTreeSafe(dirPath)
            removedTombstones++
            reclaimedTombstoneIds.push(candidate.projectId)
            reclaimedFiles += Math.max(1, removed.files)
            reclaimedBytes += removed.bytes
          } catch (error) {
            if (!hasCode(error, 'ENOENT')) errors.push({ target: dirPath, message: errorMessage(error) })
          }
        }
        if (removedTombstones > 0) await syncDirectory(projectsRoot)
      })
    } catch (error) {
      errors.push({ target: projectsRoot, message: errorMessage(error) })
    }
  }

  return {
    dataRoot: resolvedRoot,
    applied: true,
    retainLatestDispatches,
    ...(tombstoneMaxAgeDays === undefined ? {} : { tombstoneMaxAgeDays }),
    inspection,
    plannedFiles,
    plannedBytes,
    plannedItems,
    breakdown,
    reclaimedFiles,
    reclaimedBytes,
    reclaimedTombstoneIds,
    skippedLockedCarriers,
    ...(skippedOrphanSpillReason === undefined ? {} : { skippedOrphanSpillReason }),
    errors,
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`
}
