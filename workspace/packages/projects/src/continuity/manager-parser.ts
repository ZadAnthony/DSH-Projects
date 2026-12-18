/** Strict model-output parsing and actual delivered-source collection. */
import { createHash } from 'node:crypto'
import { decodeNativeProjectSource, nativeProjectSourceKey } from '../shared/native-source.ts'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SourceRef } from '../records/records-types.ts'
import type { SessionManagerDecision } from './types.ts'
import { visibleSourceItemText } from '../sources/model-visible-content.ts'

/** Failures have no switch side effects; the coordinator records their actual category. */
export class SessionManagerEvaluationError extends Error {
  readonly repairable: boolean
  constructor(
    readonly code: 'invalid-output' | 'failed' | 'cancelled' | 'busy' | 'unavailable',
    message: string,
    options?: ErrorOptions & { readonly repairable?: boolean },
  ) {
    super(message, options)
    this.name = 'SessionManagerEvaluationError'
    this.repairable = options?.repairable ?? false
  }
}

class EvidenceProvenanceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EvidenceProvenanceError'
  }
}

/** Validate a structured decision value (from JSON text or schema-enforced tool) against delivered sources. */
export function parseSessionManagerDecisionValue(value: unknown, sources: readonly SourceRef[]): SessionManagerDecision {
  try {
    if (!object(value) || Object.keys(value).length !== 4
      || !['decision', 'reason', 'continuation', 'evidence'].every(key => Object.hasOwn(value, key))) throw new Error('仅接受四个声明字段。')
    if (value.decision !== 'keep' && value.decision !== 'switch') throw new Error('decision非法。')
    if (typeof value.reason !== 'string') throw new Error('reason须为字符串。')
    if (value.continuation !== null && value.continuation !== 'same_work' && value.continuation !== 'other_work') throw new Error('continuation非法。')
    if (!Array.isArray(value.evidence)) throw new Error('evidence须为数组。')
    const actual = new Set(sources.map(nativeProjectSourceKey))
    const evidence = value.evidence.map(entry => {
      const source = resolveEvidenceEntry(entry, sources)
      if (!actual.has(nativeProjectSourceKey(source))) throw new EvidenceProvenanceError('evidence未在本次实际输入或读取中提供。')
      return source
    })
    if (value.decision === 'switch' && (!value.reason.trim() || value.continuation === null || evidence.length === 0)) throw new Error('switch缺少理由、延续关系或真实依据。')
    return { decision: value.decision, reason: value.reason, continuation: value.continuation, evidence }
  } catch (error) {
    if (error instanceof SessionManagerEvaluationError) throw error
    const repairable = !(error instanceof EvidenceProvenanceError)
    throw new SessionManagerEvaluationError('invalid-output', `会话管理Bot输出无效：${error instanceof Error ? error.message : String(error)}`, { cause: error, repairable })
  }
}

/** Parse only the final assistant JSON against sources actually supplied in this evaluation.
 * @param text - Complete final assistant text, without protocol wrapping.
 * @param sources - Exact original references supplied in input or delivered read results.
 * @returns A valid decision; malformed or invented values throw invalid-output.
 */
export function parseSessionManagerDecision(text: string, sources: readonly SourceRef[]): SessionManagerDecision {
  try {
    const value: unknown = extractJsonObject(text)
    return parseSessionManagerDecisionValue(value, sources)
  } catch (error) {
    if (error instanceof SessionManagerEvaluationError) throw error
    throw new SessionManagerEvaluationError('invalid-output', `会话管理Bot输出无效：${error instanceof Error ? error.message : String(error)}`, { cause: error, repairable: true })
  }
}

const MAX_JSON_CANDIDATE_SCANS = 64

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed.length === 0) throw new Error('输出为空。')
  try {
    return JSON.parse(trimmed)
  } catch {
    const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed)
    if (fenced !== null) {
      try { return JSON.parse(fenced[1]!.trim()) } catch { /* fall through to balanced scanner */ }
    }
    const candidates = scanBalancedJsonObjects(trimmed)
    if (candidates.length === 0) throw new Error('无法解析为合法JSON对象。')
    if (candidates.length === 1) return candidates[0]
    const decisions = candidates.filter(candidate => object(candidate) && Object.hasOwn(candidate, 'decision'))
    if (decisions.length === 1) return decisions[0]
    if (decisions.length > 1) throw new Error('检测到多个决策JSON对象，仅允许输出单个合法JSON对象。')
    throw new Error('无法解析为合法JSON对象。')
  }
}

/** String-aware balanced-brace scanner tolerating stray braces in surrounding prose. */
function scanBalancedJsonObjects(text: string): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = []
  let attempts = 0
  for (let pos = 0; pos < text.length; pos++) {
    if (text[pos] !== '{') continue
    if (!looksLikeJsonObjectStart(text, pos)) continue
    if (++attempts > MAX_JSON_CANDIDATE_SCANS) break
    const hit = readBalancedJsonObjectAt(text, pos)
    if (hit !== undefined) {
      results.push(hit.value)
      pos = hit.end - 1
    }
  }
  return results
}

function looksLikeJsonObjectStart(text: string, start: number): boolean {
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') continue
    return ch === '"' || ch === '}'
  }
  return false
}

function readBalancedJsonObjectAt(text: string, start: number): { readonly end: number; readonly value: Record<string, unknown> } | undefined {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) { escaped = false; continue }
      if (ch === '\\') { escaped = true; continue }
      if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') { depth++; continue }
    if (ch === '}') {
      depth--
      if (depth === 0) {
        try {
          const parsed: unknown = JSON.parse(text.slice(start, i + 1))
          return object(parsed) ? { end: i + 1, value: parsed } : undefined
        } catch {
          return undefined
        }
      }
    }
  }
  return undefined
}

function resolveEvidenceEntry(entry: unknown, sources: readonly SourceRef[]): SourceRef {
  let index: number | undefined
  if (typeof entry === 'number') {
    if (!Number.isSafeInteger(entry) || entry < 0 || Object.is(entry, -0)) throw new Error('evidence索引非法。')
    index = entry
  } else if (typeof entry === 'string') {
    const match = /^(?:[Ss])?(0|[1-9][0-9]*)$/.exec(entry)
    if (match === null) throw new Error('evidence短句柄格式非法。')
    index = Number(match[1])
    if (!Number.isSafeInteger(index)) throw new Error('evidence短句柄索引非法。')
  } else if (object(entry) && Object.keys(entry).length === 1 && Object.hasOwn(entry, 'sourceIndex')) {
    const rawIndex = entry.sourceIndex
    if (typeof rawIndex !== 'number' || !Number.isSafeInteger(rawIndex) || rawIndex < 0 || Object.is(rawIndex, -0)) {
      throw new Error('evidence sourceIndex非法。')
    }
    index = rawIndex
  }
  if (index !== undefined) {
    if (index >= sources.length) throw new Error('evidence短句柄索引越界。')
    return decodeNativeProjectSource(sources[index]!)
  }
  return decodeNativeProjectSource(entry)
}

/** Read references only from actual retained history excerpts/pages, never from linked sources.
 * @param content - The execution pipeline's final model-visible content.
 * @returns Exact source references attached to text actually delivered.
 */
export function deliveredManagerSources(content: readonly ContentBlock[]): SourceRef[] {
  const sources: SourceRef[] = []
  const add = (value: unknown) => {
    try { sources.push(decodeNativeProjectSource(value)) }
    catch (error) { /* Non-native result fields cannot become switch evidence. */ }
  }
  for (const block of content) {
    if (block.type !== 'text') continue
    let value: unknown
    try { value = JSON.parse(block.text) }
    catch (error) { continue /* A spill/rejection notice is not an original read. */ }
    if (!object(value)) continue
    if (Array.isArray(value.items)) for (const item of value.items) {
      if (object(item) && (visibleSourceItemText(item)?.length ?? 0) > 0) add(item.nativeSource)
    }
    if (value.format === 'projects-native-content/v1' && typeof value.text === 'string' && value.text.length > 0) add(value.delivered_source ?? value.source)
  }
  return sources
}

/** Reassemble only retained, contiguous pages of one real serialized History result. */
export class ManagerHistoryResultPages {
  private readonly pending = new Map<string, { identity: string; total: number; end: number; text: string[]; ranges: Map<number, { end: number; digest: string }> }>()
  private buffered = 0
  constructor(private readonly maximum: number) {}

  collect(content: readonly ContentBlock[]): ContentBlock[] {
    const complete: ContentBlock[] = []
    for (const block of content) {
      if (block.type !== 'text') continue
      let page: unknown
      try { page = JSON.parse(block.text) } catch { continue }
      if (!object(page) || page.format !== 'projects-tool-read-page/v1' || page.tool !== 'project_history'
        || page.encoding !== 'canonical-json' || page.page_complete !== true || typeof page.text !== 'string'
        || typeof page.snapshot_identity !== 'string' || !/^[a-f0-9]{64}$/.test(page.snapshot_identity)
        || typeof page.same_page_cursor !== 'string' || !object(page.range)) continue
      const cursor = /^([a-f0-9-]{36}):(0|[1-9][0-9]*)$/.exec(page.same_page_cursor)
      const { start, end, total } = page.range
      if (cursor === null || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)
        || (start as number) < 0 || (end as number) <= (start as number) || (end as number) > (total as number)
        || (total as number) > this.maximum || Number(cursor[2]) !== start || pointLength(page.text) !== (end as number) - (start as number)) continue
      const token = cursor[1]!, digest = hash(page.text)
      let pending = this.pending.get(token)
      if (pending !== undefined && (pending.identity !== page.snapshot_identity || pending.total !== total)) { this.drop(token); pending = undefined }
      if (pending === undefined) {
        if (start !== 0) continue
        pending = { identity: page.snapshot_identity, total: total as number, end: 0, text: [], ranges: new Map() }
        this.pending.set(token, pending)
      }
      const previous = pending.ranges.get(start as number)
      if (previous !== undefined && previous.end === end && previous.digest === digest) continue
      if (start !== pending.end || this.buffered + pointLength(page.text) > this.maximum) { this.drop(token); continue }
      pending.text.push(page.text); pending.ranges.set(start as number, { end: end as number, digest }); pending.end = end as number
      this.buffered += (end as number) - (start as number)
      if (end !== total) continue
      const text = pending.text.join('')
      this.drop(token)
      // The pager identity hashes this exact canonical JSON, including excerpt sources.
      if (page.end_of_content !== true || hash(text) !== page.snapshot_identity) continue
      try { if (object(JSON.parse(text))) complete.push({ type: 'text', text }) } catch { /* Not a complete original DTO. */ }
    }
    return complete
  }

  private drop(token: string): void {
    const pending = this.pending.get(token)
    if (pending !== undefined) { this.buffered -= pending.end; this.pending.delete(token) }
  }
}

/** Repeated verified pages carry the same body even when their observation clock/cursor changes. */
export function managerReadDelivery(content: readonly ContentBlock[]): readonly { key: string; points: number }[] {
  return content.flatMap(block => {
    if (block.type !== 'text') return []
    let identity = block.text
    try {
      const value: unknown = JSON.parse(block.text)
      if (object(value) && value.format === 'projects-tool-read-page/v1') identity = JSON.stringify([
        value.format, value.tool, value.snapshot_identity, value.encoding, value.text_field, value.range, value.text,
      ])
    } catch { /* Retention notices still count as actual delivered text. */ }
    return [{ key: hash(identity), points: pointLength(block.text) }]
  })
}

function hash(text: string): string { return createHash('sha256').update(text).digest('hex') }
function pointLength(text: string): number { let count = 0; for (const _point of text) count++; return count }

function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
