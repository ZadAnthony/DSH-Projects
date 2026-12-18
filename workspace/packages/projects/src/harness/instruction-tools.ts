import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ProjectSettingsService } from '../features/settings/service.ts'
import { settingsMutationFailure } from '../features/settings/types.ts'
import { jsonOutputSpec, jsonValue, retainCompletedToolResult } from '../sources/tool-result-retention.ts'

/** 身份由每次调用的 core.forTool 提供，目标仅能落在这个项目的 settings owner。 */
export interface InstructionToolRequest {
  readonly projectId: string
  readonly sessionId: string
  readonly hostSessionId?: string
  readonly role: 'main' | 'execution' | 'memory'
}

export interface InstructionToolPort {
  readonly service: Pick<ProjectSettingsService,
    'readProjectInstructions' | 'saveProjectInstructions' | 'readSessionInstructions' | 'saveSessionInstructions'>
  resolveRequest(exec: ToolRunContext): Promise<InstructionToolRequest>
}

type InstructionTarget = { kind: 'project' } | { kind: 'session'; session_id: string }
type InstructionSave = InstructionTarget & { instructions: string; expected_revision: number }

const projectTarget = { type: 'object', additionalProperties: false,
  properties: { kind: { type: 'string', required: true, const: 'project' } } } as const
const sessionTarget = { type: 'object', additionalProperties: false, properties: {
  kind: { type: 'string', required: true, const: 'session' },
  session_id: { type: 'string', required: true, description: 'Logical Project session id from project_read.' },
} } as const
const saveProperties = {
  instructions: { type: 'string', required: true, description: 'Complete replacement supplement (empty/blank clears only this supplement).' },
  expected_revision: { type: 'integer', required: true, description: 'Target revision read prior to edit.' },
} as const
const saveTarget = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', required: true, enum: ['project', 'session'] },
    session_id: { type: 'string', description: 'Required for "session" (omit for "project"); logical session id.' },
    ...saveProperties,
  },
} as const

export function installInstructionTools(agent: Agent, port: InstructionToolPort): () => void {
  const disposers: Array<() => unknown> = []
  const request = async (exec: ToolRunContext) => {
    exec.signal.throwIfAborted()
    const current = await port.resolveRequest(exec)
    exec.signal.throwIfAborted()
    if ((current.role !== 'main' && current.role !== 'execution') || !current.projectId || !current.sessionId) {
      throw new Error('指令工具只供当前项目真实主会话或执行会话使用。')
    }
    return { projectId: current.projectId, signal: exec.signal,
      ...(current.hostSessionId === undefined ? {} : { metadataActor: { sessionId: current.sessionId, hostSessionId: current.hostSessionId } }) }
  }
  try {
    disposers.push(agent.ctx.tools.register(defineTool({
      name: 'project_instructions_read',
      description: 'Read user-supplement instructions and revision for explicit Project/session targets without waking Agents.',
      parameters: { targets: { type: 'array', required: true, items: { oneOf: [projectTarget, sessionTarget] } } },
      output: jsonOutputSpec(),
      isConcurrencySafe: () => true,
      execute: async (args, exec) => {
        if (!Array.isArray(args.targets) || args.targets.length === 0) {
          throw new ToolArgsError(['targets: 至少需要一个目标对象（{ kind: "project" } 或 { kind: "session", session_id: "..." }）。'])
        }
        const current = await request(exec)
        const results = []
        for (const target of args.targets as InstructionTarget[]) {
          try {
            exec.signal.throwIfAborted()
            if (target.kind === 'session' && (!target.session_id || !target.session_id.trim())) {
              throw new ToolArgsError(['session 目标必须提供非空 session_id（可从 project_read 获取逻辑会话 ID）。'])
            }
            const value = target.kind === 'project'
              ? await port.service.readProjectInstructions(current)
              : await port.service.readSessionInstructions({ ...current, sessionId: target.session_id })
            results.push({ target, kind: 'read', value })
          } catch (error) { results.push({ target, ...failureResult(error) }) }
        }
        return json({ projectId: current.projectId, results })
      },
    })))
    disposers.push(agent.ctx.tools.register(retainCompletedToolResult(defineTool({
      name: 'project_instructions_save',
      description: 'Replace/clear Project or session user-supplement instructions with `expected_revision` (empty clears only that supplement). Does not alter built-in duties/Memory or wake work. Reread on conflict/unknown.',
      parameters: { targets: { type: 'array', required: true, items: saveTarget } },
      output: jsonOutputSpec(),
      execute: async (args, exec) => {
        if (!Array.isArray(args.targets) || args.targets.length === 0) {
          throw new ToolArgsError(['targets: 至少需要一个保存目标对象（含 kind、instructions、expected_revision；kind="session" 时须提供 session_id）。'])
        }
        const current = await request(exec)
        const results = []
        for (const change of args.targets as Array<{ kind: 'project' | 'session'; session_id?: string; instructions: string; expected_revision: number }>) {
          const target: InstructionTarget = change.kind === 'project' ? { kind: 'project' } : { kind: 'session', session_id: change.session_id ?? '' }
          try {
            exec.signal.throwIfAborted()
            if (change.kind === 'project' && change.session_id !== undefined) {
              throw new ToolArgsError(['project 目标不能提供 session_id；请移除 session_id 或改用 kind: "session"。'])
            }
            if (change.kind === 'session' && (!change.session_id || !change.session_id.trim())) {
              throw new ToolArgsError(['session 目标必须提供非空 session_id（可从 project_read 获取逻辑会话 ID）。'])
            }
            if (typeof change.expected_revision !== 'number' || !Number.isSafeInteger(change.expected_revision) || change.expected_revision < 0) {
              throw new ToolArgsError(['expected_revision 必须为非负整数；请先调用 project_instructions_read 获取当前 revision。'])
            }
            const result = target.kind === 'project'
              ? await port.service.saveProjectInstructions(current, change.instructions, change.expected_revision)
              : await port.service.saveSessionInstructions({ ...current, sessionId: target.session_id }, change.instructions, change.expected_revision)
            results.push({ target, ...result })
          } catch (error) { results.push({ target, ...failureResult(error) }) }
        }
        return json({ projectId: current.projectId, results })
      },
    }))))
  } catch (error) { for (const dispose of disposers.toReversed()) dispose(); throw error }
  return () => { for (const dispose of disposers.toReversed()) dispose() }
}

function failureResult(error: unknown): { kind: 'unknown'; code: string; stage: string; effect: string; message: string } | { kind: 'failed'; message: string } {
  const failure = settingsMutationFailure(error)
  return failure?.code === 'projects/metadata-write-unconfirmed' && failure.effect !== 'none'
    ? { kind: 'unknown', ...failure } : { kind: 'failed', message: errorMessage(error) }
}
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error) }
const json = jsonValue
