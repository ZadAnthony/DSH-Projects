import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ProjectMemoryService, MemoryAccessRequest } from './memory-service.ts'
import type { MemoryScope, MemorySource, SaveMemoryInput } from './memory-types.ts'
import { MEMORY_CURRENT_AUTHORITY, memoryMutationFailure, type MemoryRequestInput, type MemoryRequestPort } from './memory-types.ts'
import { memorySourceForModel } from './memory-source-model.ts'
import { projectMemoryRepresentation } from './memory-result-representation.ts'
import { ToolReadPager } from '../sources/tool-read-pages.ts'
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
  const pager = new ToolReadPager(agent)
  const readTool = (tool: ToolDefinition) => tool.name === 'project_memory_read'
    ? pager.wrap(tool, { textField: 'body' })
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
      description: 'Read this Project’s shared-memory directory of summaries (conventions, background, verified findings, choices, event recollections). Bodies are read on demand via `project_memory_read`; withdrawn entries are excluded from current use.',
      parameters: {}, output: output(),
      execute: async (_args, exec) => {
        const access = await request(exec)
        const value = await port.service.list(access)
        // Both roles share the same lossless model view before long-result paging.
        return json(projectMemoryRepresentation(access.projectId, 'project_memory_list', value, false))
      },
    }))))
    disposers.push(agent.ctx.tools.register(readTool(defineTool({
      name: 'project_memory_read',
      description: 'Read one shared-memory body, scope, nature, and sources from the current Project (`memory_id` from index). Absent/withdrawn bodies cannot be recovered from summaries.',
      parameters: { memory_id: { type: 'string', required: true, description: 'Memory id from the current Project index.' } },
      output: output(),
      execute: async (args, exec) => {
        const memory = await port.service.read(await request(exec), args.memory_id)
        return json(memory === undefined ? { unavailable: true, guidance: MEMORY_CURRENT_AUTHORITY } : { ...memory, guidance: MEMORY_CURRENT_AUTHORITY })
      },
    }))))
    if (installation.kind === 'work') {
      const requests = installation.port.requests
      disposers.push(agent.ctx.tools.register(defineTool({
        name: 'project_memory_request',
        description: 'Forward an explicit user request to remember, correct, or withdraw shared memory with the original USER message locator and needed `context_sources` (no fabricated quotes). `accepted` means queued for Memory Bot, not saved; does not pause ongoing work.',
        parameters: {
          operation: { type: 'string', required: true, enum: ['remember', 'correct', 'withdraw'], description: 'Action explicitly requested in the original user message.' },
          source: {
            type: 'object',
            required: true,
            additionalProperties: true,
            description: 'Copy the exact original human-user event source object returned by project_history or this turn input unchanged (do not fabricate or edit fields). Legacy message locator accepted only if uniquely resolvable. Put referenced material in context_sources.',
            properties: {
              kind: { type: 'string', required: true, enum: ['native-event', 'message'] },
            },
          },
          memory_id: { type: 'string', description: 'Optional current memory id to correct or withdraw.' },
          context_sources: { type: 'array', items: sourceParameter(), description: 'Necessary original messages, tool observations or file locators; no copied chat body.' },
        }, output: output(),
        execute: async (args, exec) => json(await port.service.requestChange(await request(exec), {
          operation: args.operation, source: args.source,
          ...(args.memory_id === undefined ? {} : { memoryId: args.memory_id }),
          ...(args.context_sources === undefined ? {} : { contextSources: args.context_sources }),
        } as MemoryRequestInput, requests)),
      })))
    } else {
      disposers.push(agent.ctx.tools.register(readTool(defineTool({
        name: 'project_memory_source',
        description: 'Read an exact Project event, saved communication part, or current file source before maintaining memory. ' + MEMORY_SOURCE_RECORD_VERSIONS + ' Continue long native/communication bodies via common history `read_content` using the returned stable body source. `isUserOrigin` indicates human-user origin only, not adoption or current validity.',
        parameters: { source: { ...sourceParameter(), required: true, description: 'Real original Project source locator.' },
          before: { type: 'integer', enum: Array.from({ length: PROJECT_HISTORY_CONTEXT_MAX + 1 }, (_, index) => index), description: `0–${PROJECT_HISTORY_CONTEXT_MAX} visible entries before a native target; default 1. Not used for files.` },
          after: { type: 'integer', enum: Array.from({ length: PROJECT_HISTORY_CONTEXT_MAX + 1 }, (_, index) => index), description: `0–${PROJECT_HISTORY_CONTEXT_MAX} visible entries after a native target; default 1. Not used for files.` },
        },
        output: output(),
        execute: async (args, exec) => json(memorySourceForModel(await port.service.readSource(await request(exec), args.source as MemorySource,
          { ...(args.before === undefined ? {} : { before: args.before }), ...(args.after === undefined ? {} : { after: args.after }) }))),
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
          sources: { type: 'array', required: true, items: sourceParameter(), description: 'Real original source locators in this Project; no fabricated source ids.' },
          reconfirmed_by: { ...sourceParameter(), description: 'Only for explicit restoration: a NEW user decision locator also included in sources.' },
        },
        output: output(),
        execute: async (args, exec) => memoryWriteOutput(async () => port.service.save(await request(exec), memoryToolInput(args as MemorySaveToolArgs))),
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

export function memoryToolInput(args: MemorySaveToolArgs): SaveMemoryInput {
  if (!['project', 'session', 'file', 'topic'].includes(args.scope_kind)) throw new Error('该旧范围已退出当前适用，不能作为新保存范围。')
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

function sourceParameter(): ParameterPropertySpec {
  return {
    type: 'object',
    additionalProperties: true,
    description: 'Copy a complete source object returned by project_history, project_read, or this turn input unchanged (or { kind: "file", path, locator? }); do not fabricate or edit fields.',
    properties: {
      kind: { type: 'string', required: true, enum: ['native-event', 'message', 'tool', 'communication-part', 'file'] },
    },
  }
}

function requestIdsParameter() {
  return { type: 'array' as const, items: { type: 'string' as const },
    description: 'Explicit `request_id` values from this batch that this write serves (omit for routine maintenance; do not pass memory or call ids).' }
}

const json = jsonValue

/** Mutations with a visible but unconfirmed commit remain explicit tool outcomes. */
async function memoryWriteOutput(action: () => Promise<unknown>): Promise<JsonValue> {
  try { return json(await action()) }
  catch (error) {
    const failure = memoryMutationFailure(error)
    if (failure === undefined) throw error
    return json({ kind: 'unknown', ...failure, guidance: '内容可能已更新；请核对当前主题与索引，不要把本次当作未保存或自动重做。' })
  }
}
