import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ProjectMemoryService, MemoryAccessRequest } from './memory-service.ts'
import type { MemoryIndexEntry, MemoryScope, MemorySource, SaveMemoryInput, StoredMemoryScope } from './memory-types.ts'
import { MEMORY_CURRENT_AUTHORITY, memoryMutationFailure, type MemoryRequestInput, type MemoryRequestPort } from './memory-types.ts'
import { memorySourceForModel } from './memory-source-model.ts'
import { projectMemoryRepresentation } from './memory-result-representation.ts'
import { decodeNativeEventSource } from '../shared/native-source.ts'
import { resolveSourceHandleInput, sessionSourceHandles, type SessionSourceHandleRegistry } from '../sources/source-handles.ts'
import { ToolReadPager, toolReadDigest } from '../sources/tool-read-pages.ts'
import { jsonOutputSpec, jsonValue, retainCompletedToolResult } from '../sources/tool-result-retention.ts'
import { PROJECT_HISTORY_CONTEXT_MAX } from '../sources/project-history.ts'

/** Compact version-semantics clause for `project_memory_source` (retains all shared History/Memory-source invariants). */
const MEMORY_SOURCE_RECORD_VERSIONS =
  'Search groups saved stages sharing hostSessionId and messageId into one message candidate; '
  + 'messageGroup identifies that fact and provides versionsCursor. '
  + 'Entries without messageId stay separate; equal text and attemptId do not merge messages. '
  + 'Exact read/read_content continue to return original event versions; '
  + 'saved-prefix entries are cumulative output for attemptId. '
  + 'relatedSources links adjacent saved versions or one exact tool occurrence; '
  + 'each link keeps its own event locator, time and content.'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ParameterPropertySpec } from '@deepseek-ai/dsh-tools'

/** 工具身份在每次调用时由核心核实，模型不能传另一项目或 settings 身份。 */
export interface MemoryBotToolPort {
  service: ProjectMemoryService
  resolveRequest(exec: ToolRunContext): Promise<MemoryAccessRequest>
}

export interface MemoryToolPort extends MemoryBotToolPort {
  requests: MemoryRequestPort
}

export interface MemorySaveToolArgs {
  request_ids?: string[]
  memory_id?: string
  expected_revision?: number
  expected_generation?: string
  topic?: string
  title: string
  summary: string
  body: string
  type: 'rule' | 'preference' | 'background' | 'fact' | 'experience'
  nature: 'confirmed' | 'verified' | 'unverified'
  scope_kind: 'project' | 'session' | 'file' | 'topic'
  scope_targets?: string[]
  sources: MemorySource[]
  reconfirmed_by?: MemorySource
}

/** 工作会话只读当前记忆，并转交用户明确请求；不安装保存或撤回能力。 */
export function installMemoryTools(agent: Agent, port: MemoryToolPort): () => void {
  return installMemoryToolSet(agent, { kind: 'work', port })
}

/** 仅供公共层核实的后台 Bot；实际写入时 service 再使用 core 的真实角色。 */
export function installMemoryBotTools(agent: Agent, port: MemoryBotToolPort): () => void {
  return installMemoryToolSet(agent, { kind: 'bot', port })
}

function installMemoryToolSet(agent: Agent, installation: { kind: 'work'; port: MemoryToolPort } | { kind: 'bot'; port: MemoryBotToolPort }): () => void {
  const port = installation.port
  const sourceHandles = sessionSourceHandles(agent)
  const pager = new ToolReadPager(agent)
  const readTool = (tool: ToolDefinition) => tool.name === 'project_memory_read'
    ? pager.wrap(tool, {
      textField: 'body',
      isSnapshotFresh: async (args, exec, snapshot) => {
        const current = await port.service.read(await request(exec), String(args.memory_id))
        if (current === undefined) return false
        if (snapshot.textField === 'body' && snapshot.resource !== undefined) {
          return current.projectId === snapshot.resource.projectId
            && current.id === snapshot.resource.id
            && current.revision === snapshot.resource.revision
            && current.generation === snapshot.resource.generation
            && toolReadDigest(current.scope) === snapshot.resource.scopeDigest
            && (snapshot.cachedText === undefined || current.body === snapshot.cachedText)
        }
        return toolReadDigest(json({ ...current, guidance: MEMORY_CURRENT_AUTHORITY })) === snapshot.version
      },
    })
    : installation.kind === 'bot' ? pager.wrap(tool) : tool
  const disposers: Array<() => unknown> = [() => pager.clear()]
  const output = jsonOutputSpec
  const request = async (exec: ToolRunContext): Promise<MemoryAccessRequest> => {
    exec.signal.throwIfAborted()
    const value = await port.resolveRequest(exec)
    exec.signal.throwIfAborted()
    if (value.actor.kind !== 'session') throw new Error('记忆工具必须使用当前项目会话身份。')
    return { ...value, signal: exec.signal }
  }
  try {
    disposers.push(agent.ctx.tools.register(readTool(defineTool({
      name: 'project_memory_list',
      description: 'Read or search this Project’s shared-memory directory of summaries (sorted newest-first). Optional `query`/`scope`/`limit`/`offset` filter and paginate; bodies are read via `project_memory_read`.',
      parameters: MEMORY_LIST_PARAMETERS, output: output(),
      isConcurrencySafe: () => true,
      execute: async (args, exec) => {
        const access = await request(exec)
        const value = await port.service.list(access)
        const hasFilter = args.query !== undefined || args.scope !== undefined || args.limit !== undefined || args.offset !== undefined
        if (!hasFilter || !Array.isArray(value?.entries)) {
          // Both roles share the same lossless model view before long-result paging.
          return json(projectMemoryRepresentation(access.projectId, 'project_memory_list', value, false))
        }
        return json(filterMemoryListSnapshot(value, args))
      },
    }))))
    disposers.push(agent.ctx.tools.register(readTool(defineTool({
      name: 'project_memory_read',
      description: 'Read one shared-memory body, scope, nature, and sources from the current Project (`memory_id` from index). Absent/withdrawn bodies cannot be recovered from summaries.',
      parameters: { memory_id: { type: 'string', required: true, description: 'Memory id from the current Project index.' } },
      output: output(),
      isConcurrencySafe: () => true,
      execute: async (args, exec) => {
        const memory = await port.service.read(await request(exec), args.memory_id)
        return json(memory === undefined ? { unavailable: true, guidance: MEMORY_CURRENT_AUTHORITY } : { ...memory, guidance: MEMORY_CURRENT_AUTHORITY })
      },
    }))))
    if (installation.kind === 'work') {
      const requests = installation.port.requests
      disposers.push(agent.ctx.tools.register(defineTool({
        name: 'project_memory_request',
        description: 'Forward an explicit user request to remember, correct, or withdraw shared memory with the original USER message locator (short handle "H1" or full source object) and needed `context_sources` (no fabricated quotes). `accepted` means queued for Memory Bot, not saved; does not pause ongoing work.',
        parameters: {
          operation: { type: 'string', required: true, enum: ['remember', 'correct', 'withdraw'], description: 'Action explicitly requested in the original user message.' },
          source: {
            required: true,
            description: 'Short handle ("H1"/{source_handle}) or exact original human-user event source object returned by project_history/project_read unchanged (legacy message locator accepted if uniquely resolvable). Put referenced material in context_sources.',
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                additionalProperties: true,
                properties: {
                  kind: { type: 'string', enum: ['native-event', 'message'] },
                  source_handle: { type: 'string' },
                },
              },
            ],
          },
          memory_id: { type: 'string', description: 'Optional current memory id to correct or withdraw.' },
          context_sources: { type: 'array', items: sourceParameter(), description: 'Necessary original messages, tool observations or file locators ("H1"/{source_handle} or full source object); no copied chat body.' },
        }, output: output(),
        execute: async (args, exec) => {
          const resolvedSource = resolveSourceHandleInput(args.source, sourceHandles, 'source')
          const resolvedContext = args.context_sources === undefined
            ? undefined
            : (args.context_sources as unknown[]).map((entry, idx) => resolveSourceHandleInput(entry, sourceHandles, `context_sources[${idx}]`))
          return json(await port.service.requestChange(await request(exec), {
            operation: args.operation,
            source: resolvedSource,
            ...(args.memory_id === undefined ? {} : { memoryId: args.memory_id }),
            ...(resolvedContext === undefined ? {} : { contextSources: resolvedContext }),
          } as MemoryRequestInput, requests))
        },
      })))
    } else {
      disposers.push(agent.ctx.tools.register(readTool(defineTool({
        name: 'project_memory_source',
        description: 'Read an exact Project event, saved communication part, or current file source before maintaining memory. ' + MEMORY_SOURCE_RECORD_VERSIONS + ' Continue long native/communication bodies via common history `read_content` using the returned stable body source. `isUserOrigin` indicates human-user origin only, not adoption or current validity.',
        parameters: { source: { ...sourceParameter('Short handle ("H1"/{source_handle}) or real original Project source locator.'), required: true },
          before: { type: 'integer', enum: Array.from({ length: PROJECT_HISTORY_CONTEXT_MAX + 1 }, (_, index) => index), description: `0–${PROJECT_HISTORY_CONTEXT_MAX} visible entries before a native target; default 1. Not used for files.` },
          after: { type: 'integer', enum: Array.from({ length: PROJECT_HISTORY_CONTEXT_MAX + 1 }, (_, index) => index), description: `0–${PROJECT_HISTORY_CONTEXT_MAX} visible entries after a native target; default 1. Not used for files.` },
        },
        output: output(),
        isConcurrencySafe: () => true,
        execute: async (args, exec) => {
          const resolvedSource = resolveSourceHandleInput(args.source, sourceHandles, 'source') as MemorySource
          const evidence = memorySourceForModel(await port.service.readSource(await request(exec), resolvedSource,
            { ...(args.before === undefined ? {} : { before: args.before }), ...(args.after === undefined ? {} : { after: args.after }) }))
          return json(annotateMemorySourceEvidence(evidence, sourceHandles))
        },
      }))))
      disposers.push(agent.ctx.tools.register(retainCompletedToolResult(defineTool({
        name: 'project_memory_save',
        description: 'Memory Bot only: create or update one shared memory theme and sync index (types: user conventions/preferences, Project background, verified findings, important choice reasons/conditions, or `experience` event recollections; preserve manual user entries). Keep summary/body/scope/sources consistent; read current body/revision first and pass `expected_revision` (+ `expected_generation` when present) on edits, rereading on conflict. Skip save if unchanged; report saved/conflict/partial/unknown honestly (reread before repeating on unknown). Restoring withdrawn items requires a new explicit human-user decision.',
        parameters: {
          request_ids: requestIdsParameter(),
          memory_id: { type: 'string', description: 'Existing id to correct; omit for a new theme.' },
          expected_revision: { type: 'integer', description: 'Current revision read before correcting an existing theme. If the read also returns generation, pass it unchanged as expected_generation; an earlier incarnation cannot edit a restored theme.' },
          expected_generation: { type: 'string', description: 'Opaque generation from the current body read, when present. Preserve it with expected_revision for an edit; omit both when explicitly restoring an absent theme.' },
          topic: { type: 'string', description: 'Optional explicit filename theme for a new file. Omit for a system-assigned UUID filename independent of the display title. Explicit themes retain filename validation and never overwrite an existing file; existing memories keep their path when edited.' },
          title: { type: 'string', required: true, description: 'Human-readable theme title.' },
          summary: { type: 'string', required: true, description: 'Short current summary for the index; maintain it with the body.' },
          body: { type: 'string', required: true, description: 'Reusable theme content supported by its actual sources and adoption scope; keep verified findings distinct from user conventions.' },
          type: { type: 'string', required: true, enum: ['rule', 'preference', 'background', 'fact', 'experience'], description: 'Organization label. experience includes important choice reasons/conditions and event recollections with follow-up sources; no mandatory event object.' },
          nature: { type: 'string', required: true, enum: ['confirmed', 'verified'], description: 'Confirmed for the parts the user actually expressed or adopted; verified for findings with evidence and conditions. A user-message locator alone does not confirm the theme.' },
          scope_kind: { type: 'string', required: true, enum: ['project', 'session', 'file', 'topic'], description: 'Actual current scope from the source; never broaden a local preference or retired work scope automatically.' },
          scope_targets: { type: 'array', items: { type: 'string' }, description: 'Session ids, canonical file paths or exact topics for the chosen scope; omit for project.' },
          sources: { type: 'array', required: true, items: sourceParameter(), description: 'Real original source handles ("H1"/{source_handle}) or locators in this Project; no fabricated source ids.' },
          reconfirmed_by: sourceParameter('Only for explicit restoration: a NEW user decision handle ("H1"/{source_handle}) or locator also included in sources.'),
        },
        output: output(),
        execute: async (args, exec) => {
          const resolvedSources = (args.sources as unknown[]).map((entry, idx) => resolveSourceHandleInput(entry, sourceHandles, `sources[${idx}]`)) as MemorySource[]
          const resolvedReconfirmed = args.reconfirmed_by === undefined
            ? undefined
            : resolveSourceHandleInput(args.reconfirmed_by, sourceHandles, 'reconfirmed_by') as MemorySource
          const input = memoryToolInput({
            ...(args as unknown as MemorySaveToolArgs),
            sources: resolvedSources,
            ...(resolvedReconfirmed === undefined ? {} : { reconfirmed_by: resolvedReconfirmed }),
          })
          return memoryWriteOutput(async () => port.service.save(await request(exec), input))
        },
      }))))
      disposers.push(agent.ctx.tools.register(retainCompletedToolResult(defineTool({
        name: 'project_memory_withdraw',
        description: 'Withdraw one shared memory on user request (clears body/summary while keeping id/source withdrawal markers to prevent revival; leaves original files/chat untouched). Report partial outcomes honestly.',
        parameters: {
          request_ids: requestIdsParameter(),
          memory_id: { type: 'string', required: true, description: 'Existing memory to withdraw.' },
          expected_revision: { type: 'integer', required: true, description: 'Current revision from the body read.' },
          expected_generation: { type: 'string', description: 'Opaque generation from the current body read, when present; required with expected_revision for a restored theme.' },
        }, output: output(),
        execute: async (args, exec) => memoryWriteOutput(async () => port.service.withdraw(await request(exec), args.memory_id, args.expected_revision, args.expected_generation)),
      }))))
    }
  } catch (error) {
    for (const dispose of disposers.toReversed()) dispose()
    throw error
  }
  return () => { for (const dispose of disposers.toReversed()) dispose() }
}

export const MEMORY_LIST_PARAMETERS = {
  query: { type: 'string', description: 'Case-insensitive space-separated terms (AND match across title/summary/id/scope).' },
  scope: { type: 'string', description: 'Scope kind (project|session|file|topic) or target substring.' },
  limit: { type: 'integer', description: 'Max entries to return (>= 1).' },
  offset: { type: 'integer', description: '0-based start offset (>= 0).' },
} as const

export function memoryToolInput(args: MemorySaveToolArgs): SaveMemoryInput {
  if (!['project', 'session', 'file', 'topic'].includes(args.scope_kind)) {
    throw new ToolArgsError([`scope_kind "${String(args.scope_kind)}" 无效（该旧范围已退出当前适用，不能作为新保存范围）；请使用 "project"、"session"、"file" 或 "topic"。`])
  }
  const targets = args.scope_targets ?? []
  const scope: MemoryScope = args.scope_kind === 'project' ? { kind: 'project' }
    : args.scope_kind === 'session' ? { kind: 'session', sessionIds: targets }
    : args.scope_kind === 'file' ? { kind: 'file', paths: targets }
    : { kind: 'topic', topics: targets }
  return {
    title: args.title, summary: args.summary, body: args.body, type: args.type, nature: args.nature,
    scope, sources: args.sources,
    ...(args.memory_id === undefined ? {} : { id: args.memory_id }),
    ...(args.expected_revision === undefined ? {} : { expectedRevision: args.expected_revision }),
    ...(args.expected_generation === undefined ? {} : { expectedGeneration: args.expected_generation }),
    ...(args.topic === undefined ? {} : { topic: args.topic }),
    ...(args.reconfirmed_by === undefined ? {} : { reconfirmedBy: args.reconfirmed_by }),
  }
}

function sourceParameter(description?: string): ParameterPropertySpec {
  return {
    description: description ?? 'Short handle ("H1"/{source_handle}) or full source object returned by project_history/project_read (or { kind: "file", path, locator? }).',
    oneOf: [
      { type: 'string' },
      {
        type: 'object',
        additionalProperties: true,
        properties: {
          kind: { type: 'string', enum: ['native-event', 'message', 'tool', 'communication-part', 'file'] },
          source_handle: { type: 'string' },
        },
      },
    ],
  }
}

function annotateMemorySourceEvidence(value: unknown, sourceHandles: SessionSourceHandleRegistry): unknown {
  const annotated = sourceHandles.annotateResult(value)
  if (annotated === null || typeof annotated !== 'object' || Array.isArray(annotated)) return annotated
  const root = annotated as Record<string, unknown>
  if (!Array.isArray(root.nativeItems)) return annotated
  let itemsChanged = false
  const nativeItems = root.nativeItems.map(entry => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry
    const item = entry as Record<string, unknown>
    if (item.nativeSource === null || typeof item.nativeSource !== 'object' || Array.isArray(item.nativeSource)
      || (item.nativeSource as Record<string, unknown>).kind !== 'native-event') return entry
    try {
      const handle = sourceHandles.register(decodeNativeEventSource(item.nativeSource))
      if (item.source_handle === handle) return entry
      itemsChanged = true
      return { ...item, source_handle: handle }
    } catch {
      return entry
    }
  })
  return itemsChanged ? { ...root, nativeItems } : annotated
}

function requestIdsParameter() {
  return { type: 'array' as const, items: { type: 'string' as const },
    description: 'Explicit `request_id` values from this batch that this write serves (omit for routine maintenance; do not pass memory or call ids).' }
}

const json = jsonValue

export interface MemoryListFilterArgs {
  readonly query?: string
  readonly scope?: string
  readonly limit?: number
  readonly offset?: number
}

export function filterMemoryListSnapshot(
  value: { projectId: string; entries: MemoryIndexEntry[]; indexSynchronized: boolean; issues: unknown[] },
  args: MemoryListFilterArgs,
) {
  const offset = args.offset ?? 0
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new ToolArgsError(['offset 必须为非负整数（>= 0），请修正后重试。'])
  }
  const limit = args.limit
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new ToolArgsError(['limit 必须为正整数（>= 1），请修正后重试。'])
  }
  let filtered = value.entries
  if (typeof args.scope === 'string' && args.scope.trim() !== '') {
    const scopeFilter = args.scope.trim().toLowerCase()
    filtered = filtered.filter(entry => matchesMemoryScopeFilter(entry.scope, scopeFilter))
  }
  if (typeof args.query === 'string' && args.query.trim() !== '') {
    const terms = args.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    filtered = filtered.filter(entry => {
      const haystack = [
        entry.id,
        entry.title,
        entry.summary,
        entry.type,
        entry.nature,
        entry.scope.kind,
        ...scopeTargets(entry.scope),
      ].join('\n').toLowerCase()
      return terms.every(term => haystack.includes(term))
    })
  }
  const total = value.entries.length
  const matched = filtered.length
  const page = limit === undefined ? filtered.slice(offset) : filtered.slice(offset, offset + limit)
  return {
    projectId: value.projectId,
    entries: page,
    total,
    matched,
    offset,
    ...(limit === undefined ? {} : { limit }),
    hasMore: offset + page.length < matched,
    indexSynchronized: value.indexSynchronized,
    issues: value.issues,
    indexNotice: '已按筛选/分页返回当前有效记忆条目；摘要不代表已读原文，正文请按需调用 project_memory_read。',
  }
}

function scopeTargets(scope: StoredMemoryScope): readonly string[] {
  switch (scope.kind) {
    case 'project': return []
    case 'session': return scope.sessionIds
    case 'file': return scope.paths
    case 'topic': return scope.topics
  }
}

function matchesMemoryScopeFilter(scope: StoredMemoryScope, filter: string): boolean {
  if (filter === 'project' || filter === 'session' || filter === 'file' || filter === 'topic') {
    return scope.kind === filter
  }
  const colon = filter.indexOf(':')
  if (colon > 0) {
    const kind = filter.slice(0, colon)
    const target = filter.slice(colon + 1).trim()
    if (kind === 'project') return scope.kind === 'project'
    if (kind === 'session' || kind === 'file' || kind === 'topic') {
      if (scope.kind !== kind) return false
      return target === '' || scopeTargets(scope).some(value => value.toLowerCase().includes(target))
    }
  }
  return scopeTargets(scope).some(value => value.toLowerCase().includes(filter))
}

/** Mutations with a visible but unconfirmed commit remain explicit tool outcomes. */
async function memoryWriteOutput(action: () => Promise<unknown>): Promise<JsonValue> {
  try { return json(await action()) }
  catch (error) {
    const failure = memoryMutationFailure(error)
    if (failure === undefined) throw error
    return json({ kind: 'unknown', ...failure, guidance: '内容可能已更新；请核对当前主题与索引，不要把本次当作未保存或自动重做。' })
  }
}
