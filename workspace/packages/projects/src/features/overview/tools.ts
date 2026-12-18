import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { OverviewBlockInput, OverviewRequest } from './contract.ts'
import type { OverviewService } from './service.ts'
import { durableMutationDetails } from '../../shared/metadata-files.ts'
import { jsonOutputSpec } from '../../sources/tool-result-retention.ts'
import { resolveOverviewSourceInput, sessionSourceHandles, type SessionSourceHandleRegistry } from '../../sources/source-handles.ts'
import { projectOverviewModelResult } from './model-result.ts'

const OVERVIEW_CONTENT = {
  oneOf: [
    { type: 'object', additionalProperties: false, properties: {
      type: { type: 'string', required: true, const: 'text' },
      text: { type: 'string', required: true },
    } },
    { type: 'object', additionalProperties: false, properties: {
      type: { type: 'string', required: true, const: 'list' },
      items: { type: 'array', required: true, items: { type: 'string' } },
    } },
    { type: 'object', additionalProperties: false, properties: {
      type: { type: 'string', required: true, const: 'table' },
      columns: { type: 'array', required: true, items: { type: 'string' } },
      rows: { type: 'array', required: true, items: { type: 'array', items: { type: 'string' } } },
    } },
  ],
} as const

const OVERVIEW_SOURCE = {
  description: 'Handle ("H1"/{source_handle}) or {kind:"native",source}|{kind:"library",location}|{kind:"session",id}|{kind:"memory",topicId}.',
  oneOf: [
    { type: 'string' },
    {
      type: 'object',
      additionalProperties: true,
      properties: {
        kind: { type: 'string', enum: ['native', 'library', 'session', 'memory'] },
        source_handle: { type: 'string' },
      },
    },
  ],
} as const

const OVERVIEW_BLOCK_OBJECT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true, description: 'ASCII `[A-Za-z0-9][A-Za-z0-9_-]*`.' },
    title: { type: 'string', required: true },
    summary: { type: 'string', description: 'Optional scan summary; omit only to clear.' },
    content: { ...OVERVIEW_CONTENT, required: true },
    sources: { type: 'array', required: true, items: OVERVIEW_SOURCE },
  },
} as const

function decodeOverviewBlockArg(raw: unknown, sourceHandles?: SessionSourceHandleRegistry): OverviewBlockInput {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) }
    catch (error) {
      throw new ToolArgsError([`block_json: invalid JSON string (${error instanceof Error ? error.message : String(error)}); prefer passing a structured object directly.`])
    }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ToolArgsError(['block_json: must be a structured OverviewBlockInput object (or JSON string encoding one) with id, title, content, and sources.'])
  }
  const block = value as Record<string, unknown>
  if (Array.isArray(block.sources)) {
    let changed = false
    const sources = block.sources.map((entry, index) => {
      const resolved = resolveOverviewSourceInput(entry, sourceHandles, `block_json.sources[${index}]`)
      if (resolved !== entry) changed = true
      return resolved
    })
    if (changed) return { ...block, sources } as unknown as OverviewBlockInput
  }
  return value as OverviewBlockInput
}

export interface OverviewToolBindings {
  /** 核心按真实调用方绑定 service.core；不得把模型自报 main 传给此函数。Store 在各调用之间共用。 */
  resolveCall(exec: ToolRunContext): Promise<{ readonly service: OverviewService; readonly request: OverviewRequest }>
}

/** 维护权限只在 service 看板写入处检查，不成为其它会话工具的门槛。 */
export function installOverviewTools(agent: Agent, bindings: OverviewToolBindings, installationRole: 'main' | 'execution' = 'main'): () => void {
  const disposers: Array<() => unknown> = []
  const sourceHandles = sessionSourceHandles(agent)
  const run = async (exec: ToolRunContext, operation: (call: Awaited<ReturnType<OverviewToolBindings['resolveCall']>>) => Promise<unknown>): Promise<JsonValue> => {
    exec.signal.throwIfAborted()
    try { return await operation(await bindings.resolveCall(exec)) as JsonValue }
    catch (error) {
      const detail = durableMutationDetails(error)
      if (detail !== undefined && detail.effect !== 'none') return { kind: 'unknown', ...detail }
      throw error
    }
  }
  try {
    disposers.push(agent.ctx.tools.register(defineTool({
      name: 'project_overview_read',
      description: 'Read Project board blocks, summaries, and source links without waking Agents. Newer user chat overrides board.',
      parameters: {}, output: jsonOutputSpec(), isConcurrencySafe: () => true, execute: (_args, exec) => run(exec, async call => projectOverviewModelResult(await call.service.read(call.request, exec.signal))),
    })))
    if (installationRole === 'main') {
      disposers.push(agent.ctx.tools.register(defineTool({
        name: 'project_overview_put_block',
        description: 'Main only: add/replace one board block (`block_json` object or legacy JSON string). Include scan `summary` alongside `content`; omit `summary` only to clear. Reread on `unknown`.',
        parameters: {
          block_json: {
            required: true,
            oneOf: [
              OVERVIEW_BLOCK_OBJECT,
              { type: 'string' },
            ],
          },
        }, output: jsonOutputSpec(),
        execute: (args, exec) => {
          exec.signal.throwIfAborted()
          const block = decodeOverviewBlockArg(args.block_json, sourceHandles)
          return run(exec, call => call.service.putBlock({ ...call.request, block }))
        },
      })))
      disposers.push(agent.ctx.tools.register(defineTool({
        name: 'project_overview_remove_block',
        description: 'Main only: remove one board block (preserves chat, files, Memory). Reread on `unknown`.',
        parameters: { block_id: { type: 'string', required: true } }, output: jsonOutputSpec(),
        execute: (args, exec) => run(exec, call => call.service.removeBlock({ ...call.request, blockId: args.block_id })),
      })))
      disposers.push(agent.ctx.tools.register(defineTool({
        name: 'project_overview_reorder',
        description: 'Main only: reorder board blocks (list every current `block_id` once). Reread on `unknown`.',
        parameters: { block_ids: { type: 'array', required: true, items: { type: 'string' } } }, output: jsonOutputSpec(),
        execute: (args, exec) => run(exec, call => call.service.reorderBlocks({ ...call.request, blockIds: args.block_ids })),
      })))
    }
  } catch (error) { for (const dispose of disposers.reverse()) dispose(); throw error }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
