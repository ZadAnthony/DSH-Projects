/**
 * Dynamic window-scaled compaction headroom and tail-safe / JSON-safe
 * tool-result pruning helpers for ProjectsCompactionEngine.
 */
import { toolPairingBalancedBefore, type CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-compaction/types'
import { freezeMessage, type ContentBlock, type ToolCallId, type ToolResultMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type EpochHeader, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tool-registry-ptc/types'
import type { TokenMeasurement, TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { DIRECT_PROJECT_EVIDENCE_TOOLS } from '../../harness/project-read-evidence.ts'

/** Fixed marker matching @deepseek-ai/dsh-compaction-tool-result-pruner. */
const PRUNE_MARKER = '\n\n[... tool result middle pruned ...]\n\n'

export interface ToolResultPrunerConfigLike {
  readonly thresholdChars: number
  readonly headChars: number
  readonly tailChars: number
}

export interface PrunedEntryLike {
  readonly originalSeq: SessionSeq
  readonly replacementSeq: SessionSeq
  readonly callId: ToolCallId
  readonly charsBefore: number
  readonly charsAfter: number
}

export interface PruneResultLike {
  readonly pruned: PrunedEntryLike[]
  readonly charsRemoved: number
}

export interface ToolResultPrunerLike {
  readonly config: ToolResultPrunerConfigLike
  measureContent(blocks: readonly ContentBlock[]): number
  pruneContent(blocks: readonly ContentBlock[]): ContentBlock[] | null
  pruneSession(session: Session): PruneResultLike
}

export interface PruneObservation {
  readonly prunedCount: number
  readonly charsRemoved: number
  readonly preTokens: number
  readonly postTokens: number
}

export interface ActiveCompactionScope {
  readonly trigger: CompactionTrigger | 'manual' | 'model-switch'
  readonly header?: EpochHeader
  readonly retainTokens?: number
  readonly thresholdTokens?: number
  readonly scaledMaxTokens?: number
  pruneObservation?: PruneObservation
}

/**
 * Cap default compaction headroom proportionally to the model's usable message
 * budget so 32K/64K/128K/200K windows trigger near ~80% without throwing
 * TargetPressureConfigError, while preserving 1M defaults and explicit tighter caps.
 */
export function computeScaledHeadroomTokens(
  configuredHeadroom: number,
  contextWindow: number,
  reservedCompletionTokens: number,
  thresholdRatio: number,
): number {
  if (!Number.isInteger(contextWindow) || contextWindow <= 0
    || !Number.isInteger(reservedCompletionTokens) || reservedCompletionTokens < 0) {
    return configuredHeadroom
  }
  const messageBudget = contextWindow - reservedCompletionTokens
  if (messageBudget <= 0) return configuredHeadroom
  const ratioTarget = Math.floor(contextWindow * thresholdRatio)
  if (messageBudget - configuredHeadroom >= ratioTarget && messageBudget - configuredHeadroom > 0) {
    return configuredHeadroom
  }
  const proportionalCap = Math.max(0, Math.floor(messageBudget * 0.1))
  const maxSafeHeadroom = Math.max(0, messageBudget - 1)
  return Math.min(configuredHeadroom, proportionalCap, maxSafeHeadroom)
}

/**
 * Compute the first surface index belonging to the retained working tail,
 * matching BasicCompactionEngine's `selectCompactableRange` boundary and
 * expanding backward to avoid splitting an assistant tool-call/result pair.
 */
export function computeRetainedTailStartIndex(
  session: Session,
  measurement: TokenMeasurement,
  retainTokens: number,
): number {
  const pricedNodes = measurement.nodes
  const surfaceNodes = session.surface.nodes
  if (pricedNodes.length === 0 || surfaceNodes.length !== pricedNodes.length) {
    return surfaceNodes.length
  }
  const head = session.eventAt(surfaceNodes[0]!)
  const firstIdx = head?.type === 'system/message' ? 1 : 0

  let accumulated = 0
  let keepFromIdx = pricedNodes.length
  for (let index = pricedNodes.length - 1; index >= 0; index -= 1) {
    accumulated += pricedNodes[index]!.tokens
    keepFromIdx = index
    if (accumulated >= retainTokens) break
  }
  if (keepFromIdx <= firstIdx) return firstIdx

  while (keepFromIdx > firstIdx) {
    if (toolPairingBalancedBefore(session, surfaceNodes[keepFromIdx]!)) break
    keepFromIdx -= 1
  }
  return keepFromIdx
}

function codePointLength(text: string): number {
  return Array.from(text).length
}

function measureTextBlocks(blocks: readonly ContentBlock[]): number {
  let chars = 0
  for (const block of blocks) {
    if (block.type === 'text') chars += codePointLength(block.text)
  }
  return chars
}

function parseStructuredJson(
  text: string,
): { readonly trimmed: string; readonly value: Record<string, unknown> | unknown[] } | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  const first = trimmed[0]
  if (first !== '{' && first !== '[') return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed !== null && typeof parsed === 'object') {
      return { trimmed, value: parsed as Record<string, unknown> | unknown[] }
    }
  } catch {
    return undefined
  }
  return undefined
}

function looksLikeProjectsEvidenceJson(value: Record<string, unknown> | unknown[]): boolean {
  if (Array.isArray(value)) return false
  if (typeof value.format === 'string' && value.format.startsWith('projects-')) return true
  if (typeof value.projectId === 'string' && (
    typeof value.documentStatus === 'string'
    || Array.isArray(value.entries)
    || typeof value.body === 'string'
    || typeof value.memoryId === 'string'
  )) {
    return true
  }
  if (Array.isArray(value.items) && value.items.some(item => (
    item !== null && typeof item === 'object' && !Array.isArray(item) && 'nativeSource' in item
  ))) {
    return true
  }
  if (value.source !== null && typeof value.source === 'object' && !Array.isArray(value.source)) {
    const source = value.source as Record<string, unknown>
    if ('nativeSource' in source
      || (typeof source.format === 'string' && source.format.startsWith('projects-'))) {
      return true
    }
  }
  return false
}

/** Resolve the originating tool name and call seq for a `tool/result` event. */
function resolveToolOrigin(
  session: Session,
  resultEvent: SessionEvent<'tool/result'>,
): { readonly name?: string; readonly callSeq?: SessionSeq } {
  const callId = resultEvent.data.message.toolCallId
  const visited = new Set<number>()
  const queue: SessionSeq[] = [...(resultEvent.sourceEventSeqs ?? [])]
  while (queue.length > 0 && visited.size < 16) {
    const seq = queue.shift()!
    if (visited.has(Number(seq))) continue
    visited.add(Number(seq))
    const sourceEvent = session.eventAt(seq)
    if (sourceEvent === undefined) continue
    if (sourceEvent.type === 'tool/call' && sourceEvent.data.callId === callId) {
      return { name: sourceEvent.data.name, callSeq: sourceEvent.seq }
    }
    if (sourceEvent.type === 'tool/result' && sourceEvent.sourceEventSeqs !== undefined) {
      queue.push(...sourceEvent.sourceEventSeqs)
    }
  }

  for (let index = Number(resultEvent.seq) - 1; index >= 0; index -= 1) {
    const event = session.eventAt(SessionSeq(index))
    if (event === undefined) continue
    if (event.type === 'tool/call' && event.data.callId === callId) {
      return { name: event.data.name, callSeq: event.seq }
    }
    if (event.type === 'assistant/message') {
      for (const block of event.data.message.content) {
        if (block.type === 'tool-call' && block.id === callId) {
          return { name: block.name, callSeq: event.seq }
        }
      }
    }
  }
  return {}
}

function isProjectsEvidenceToolResult(
  session: Session,
  resultEvent: SessionEvent<'tool/result'>,
): boolean {
  const origin = resolveToolOrigin(session, resultEvent)
  if (origin.name !== undefined && DIRECT_PROJECT_EVIDENCE_TOOLS.has(origin.name)) {
    return true
  }
  if (origin.name === 'run_code') {
    const callId = resultEvent.data.message.toolCallId
    const start = origin.callSeq === undefined ? 0 : Number(origin.callSeq) + 1
    for (let index = start; index < Number(resultEvent.seq); index += 1) {
      const event = session.eventAt(SessionSeq(index))
      if (
        event?.type === 'tool/ptc-dispatch'
        && event.data.rootCallId === callId
        && !event.data.isError
        && DIRECT_PROJECT_EVIDENCE_TOOLS.has(event.data.name)
      ) {
        return true
      }
    }
  }
  return false
}

function buildPrunedJsonEnvelope(
  originalText: string,
  parsed: Record<string, unknown> | unknown[],
  maxChars: number,
  headBudget: number,
  tailBudget: number,
): string | null {
  const points = Array.from(originalText)
  const originalChars = points.length
  if (originalChars <= maxChars) return null

  const base: Record<string, unknown> = Array.isArray(parsed)
    ? {
      pruned: true,
      notice: 'Tool result JSON middle pruned during compaction.',
      rootType: 'array',
      length: parsed.length,
      originalChars,
    }
    : {
      pruned: true,
      notice: 'Tool result JSON middle pruned during compaction.',
      rootType: 'object',
      keyCount: Object.keys(parsed).length,
      keys: Object.keys(parsed).slice(0, 32),
      originalChars,
    }

  const baseText = JSON.stringify(base)
  const baseLen = codePointLength(baseText)
  if (baseLen >= originalChars || baseLen > maxChars) {
    const minimal = JSON.stringify({ pruned: true, originalChars })
    const minimalLen = codePointLength(minimal)
    return minimalLen < originalChars && minimalLen <= maxChars ? minimal : null
  }

  let head = Math.min(headBudget, Math.max(0, Math.floor((maxChars - baseLen) * 0.55)))
  let tail = Math.min(tailBudget, Math.max(0, Math.floor((maxChars - baseLen) * 0.2)))
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const envelope = {
      ...base,
      ...(head > 0 ? { headPreview: points.slice(0, head).join('') } : {}),
      ...(tail > 0 ? { tailPreview: points.slice(Math.max(0, originalChars - tail)).join('') } : {}),
    }
    const serialized = JSON.stringify(envelope)
    const len = codePointLength(serialized)
    if (len <= maxChars && len < originalChars) return serialized
    head = Math.floor(head / 2)
    tail = Math.floor(tail / 2)
  }
  return baseLen < originalChars && baseLen <= maxChars ? baseText : null
}

function slicePlainTextBlock(text: string, maxChars: number, headBudget: number, tailBudget: number): string {
  const points = Array.from(text)
  if (points.length <= maxChars) return text
  const markerLen = codePointLength(PRUNE_MARKER)
  if (maxChars <= markerLen) return points.slice(0, maxChars).join('')
  const available = maxChars - markerLen
  const head = Math.min(headBudget, Math.floor(available * 0.75))
  const tail = Math.min(tailBudget, Math.max(0, available - head))
  return points.slice(0, head).join('') + PRUNE_MARKER + points.slice(points.length - tail).join('')
}

/**
 * JSON-safe content pruning:
 * - Never prunes Projects read-evidence tool results (preserves projectReadEvidence).
 * - Never mid-slices valid JSON into malformed JSON; replaces generic oversized
 *   JSON objects/arrays with a valid, strictly smaller JSON envelope.
 * - Delegates plain-text tool outputs to the native ToolResultPruner verbatim.
 */
export function pruneToolResultContentSafe(
  pruner: ToolResultPrunerLike,
  blocks: readonly ContentBlock[],
  isProjectEvidence: boolean,
): ContentBlock[] | null {
  if (isProjectEvidence) return null
  const totalBefore = measureTextBlocks(blocks)
  if (totalBefore <= pruner.config.thresholdChars) return null

  const parsedBlocks = blocks.map(block => (
    block.type === 'text' ? parseStructuredJson(block.text) : undefined
  ))
  let hasStructuredJson = false
  for (const parsed of parsedBlocks) {
    if (parsed === undefined) continue
    hasStructuredJson = true
    if (looksLikeProjectsEvidenceJson(parsed.value)) return null
  }

  if (!hasStructuredJson) {
    return pruner.pruneContent(blocks)
  }

  const textBlockIndices: number[] = []
  for (let index = 0; index < blocks.length; index += 1) {
    if (blocks[index]!.type === 'text') textBlockIndices.push(index)
  }
  const perBlockCap = Math.max(
    1,
    Math.floor(pruner.config.thresholdChars / Math.max(1, textBlockIndices.length)),
  )
  const headBudget = Math.min(pruner.config.headChars, Math.floor(perBlockCap * 0.6))
  const tailBudget = Math.min(pruner.config.tailChars, Math.floor(perBlockCap * 0.2))

  let changed = false
  const pruned: ContentBlock[] = blocks.map((block, index) => {
    if (block.type !== 'text') return block
    const blockLen = codePointLength(block.text)
    if (blockLen <= perBlockCap) return block
    const parsed = parsedBlocks[index]
    if (parsed !== undefined) {
      const replacement = buildPrunedJsonEnvelope(
        parsed.trimmed,
        parsed.value,
        perBlockCap,
        headBudget,
        tailBudget,
      )
      if (replacement === null) return block
      changed = true
      return { ...block, text: replacement }
    }
    const sliced = slicePlainTextBlock(block.text, perBlockCap, headBudget, tailBudget)
    if (sliced !== block.text) changed = true
    return { ...block, text: sliced }
  })

  if (!changed) return null
  const totalAfter = measureTextBlocks(pruned)
  if (totalAfter >= totalBefore || totalAfter > pruner.config.thresholdChars) {
    return null
  }
  return pruned
}

interface CandidateNode {
  readonly seq: SessionSeq
  readonly event: SessionEvent<'tool/result'>
}

function pruneCandidates(
  pruner: ToolResultPrunerLike,
  tokenMeter: TokenMeter,
  session: Session,
  candidates: readonly CandidateNode[],
): PruneResultLike {
  const pruned: PrunedEntryLike[] = []
  let charsRemoved = 0
  for (const { seq, event } of candidates) {
    const original = session.deriveEventMessage(event) as ToolResultMessage
    const isProjectEvidence = isProjectsEvidenceToolResult(session, event)
    const content = pruneToolResultContentSafe(pruner, original.content, isProjectEvidence)
    if (content === null) continue
    const charsBefore = pruner.measureContent(original.content)
    const charsAfter = pruner.measureContent(content)
    const message = freezeMessage<ToolResultMessage>({
      ...original,
      content,
    })
    session.append('compaction/prune', {
      shadowedRange: { start: seq, end: seq },
      shadowedSeqs: [seq],
      shadowedTokenCount: tokenMeter.estimateMessage(original),
    })
    const replacement = session.append('tool/result', {
      ...event.data,
      message,
    }, {
      surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
      sourceEventSeqs: [seq],
    })
    pruned.push({
      originalSeq: seq,
      replacementSeq: replacement.seq,
      callId: event.data.message.source.callId,
      charsBefore,
      charsAfter,
    })
    charsRemoved += charsBefore - charsAfter
  }
  return { pruned, charsRemoved }
}

/**
 * Tail-safe & JSON-safe replacement for `toolResultPruner.pruneSession(session)`:
 * - On `'pressure'` compaction, only prunes `tool/result` nodes strictly before
 *   the retained working tail; recent tail tool results stay 100% intact.
 * - On `'context-overflow'`, prunes historical nodes first and only falls back
 *   to tail nodes if still over budget (or if no historical compaction range exists).
 * - Never corrupts valid JSON tool results into invalid mid-sliced JSON.
 */
export function pruneSessionSafe(
  pruner: ToolResultPrunerLike,
  tokenMeter: TokenMeter,
  session: Session,
  scope: ActiveCompactionScope | undefined,
): PruneResultLike {
  const measurement = tokenMeter.measure(session, scope?.header)
  const retainTokens = scope?.retainTokens ?? Math.floor(measurement.surfaceTokens * 0.16)
  const keepFromIdx = computeRetainedTailStartIndex(session, measurement, retainTokens)

  const historical: CandidateNode[] = []
  const tail: CandidateNode[] = []
  const surfaceNodes = [...session.surface.nodes]
  for (let index = 0; index < surfaceNodes.length; index += 1) {
    const seq = surfaceNodes[index]!
    const event = session.eventAt(seq)
    if (event?.type !== 'tool/result') continue
    if (index < keepFromIdx) historical.push({ seq, event })
    else tail.push({ seq, event })
  }

  const recordObservation = (result: PruneResultLike, measuredAfter?: TokenMeasurement): PruneResultLike => {
    if (scope !== undefined && result.pruned.length > 0) {
      const postTokens = (measuredAfter ?? tokenMeter.measure(session, scope.header)).totalTokens
      const previous = scope.pruneObservation
      scope.pruneObservation = {
        prunedCount: (previous?.prunedCount ?? 0) + result.pruned.length,
        charsRemoved: (previous?.charsRemoved ?? 0) + result.charsRemoved,
        preTokens: previous?.preTokens ?? measurement.totalTokens,
        postTokens,
      }
    }
    return result
  }

  const firstPass = pruneCandidates(pruner, tokenMeter, session, historical)
  if (scope?.trigger !== 'context-overflow' || tail.length === 0) {
    return recordObservation(firstPass)
  }

  const afterHistorical = tokenMeter.measure(session, scope.header)
  const overBudget = scope.thresholdTokens === undefined
    || afterHistorical.totalTokens >= scope.thresholdTokens
  if (firstPass.pruned.length > 0 && !overBudget) {
    return recordObservation(firstPass, afterHistorical)
  }

  const secondPass = pruneCandidates(pruner, tokenMeter, session, tail)
  return recordObservation({
    pruned: [...firstPass.pruned, ...secondPass.pruned],
    charsRemoved: firstPass.charsRemoved + secondPass.charsRemoved,
  })
}

/** Wrap the native ToolResultPruner service for ProjectsCompactionEngine only. */
export function createSafeToolResultPruner(
  pruner: ToolResultPrunerLike,
  tokenMeter: TokenMeter,
  activeScopes: WeakMap<Session, ActiveCompactionScope>,
): ToolResultPrunerLike {
  return {
    get config() { return pruner.config },
    measureContent: blocks => pruner.measureContent(blocks),
    pruneContent: blocks => pruneToolResultContentSafe(pruner, blocks, false),
    pruneSession: session => pruneSessionSafe(pruner, tokenMeter, session, activeScopes.get(session)),
  }
}
