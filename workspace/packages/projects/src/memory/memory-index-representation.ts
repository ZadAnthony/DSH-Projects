/** Candidate-local recognition; historical memory-index blocks stay intact to preserve prefix KV cache. */
import { isDeepStrictEqual } from 'node:util'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { RequestCandidateMessage, RequestContentProjection, RequestCurrentBlock } from '../stock/request/harness.ts'
import type { MemoryContext } from './memory-types.ts'
import { renderMemoryIndex } from './memory-store.ts'
import { renderMemoryContext } from './memory-context.ts'

type Value = Record<string, unknown>
export interface MemoryListKeeperFact { readonly messageId: MessageId; readonly selector: readonly (string | number)[]; readonly value: unknown }

/** Recognizes the intact memory-index authority block without mutating historical prefix messages in place. */
export function createMemoryIndexRepresentation(projectId: string, current: MemoryContext, expected?: RequestCurrentBlock) {
  const full = expected?.value
  const source = record(full?.source)
  const enabled = expected?.producer === 'projects' && expected.key === `memory-index:${projectId}` && full != null
    && source?.kind === 'project-memory-index' && source.producer === 'projects' && source.form === 'catalog' && source.projectId === projectId
    && current.projectId === projectId && current.availability !== 'unreadable' && current.issues.length === 0
    && current.index === renderMemoryIndex(projectId, current.entries)
    && (isDeepStrictEqual(full.content, [{ type: 'text', text: renderMemoryContext(current) }])
      || isDeepStrictEqual(full.content, [{ type: 'text', text: renderMemoryContext(current, { role: 'memory' }) }]))
  const candidate = (history: readonly RequestCandidateMessage[]) => {
    if (!enabled || !expected || !full) return
    const matches = history.filter(({ message, origin }) => message.role === 'user' && message.id !== undefined
      && message.currentBlock?.producer === expected.producer && message.currentBlock.key === expected.key
      && !(origin.kind === 'literal' && origin.history !== undefined) && isDeepStrictEqual(message.source, full.source))
    const item = matches[0]
    if (matches.length !== 1 || item === undefined || item.message.role !== 'user') return
    const message = item.message
    if (message.id === undefined) return
    return isDeepStrictEqual(message.content, full.content) ? { ...message, id: message.id } : undefined
  }
  return {
    recognizes(history: readonly RequestCandidateMessage[]): boolean { return candidate(history) !== undefined },
    project(_history: readonly RequestCandidateMessage[], _facts: readonly MemoryListKeeperFact[]): readonly RequestContentProjection[] {
      // Never rewrite the historical Turn-1 memory-index in place: mutating an earlier prefix
      // message invalidates the entire Turn 1..N KV cache when project_memory_list is called.
      return []
    },
  }
}

function record(value: unknown): Value | undefined { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Value : undefined }
