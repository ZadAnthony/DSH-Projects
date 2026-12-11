import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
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
  session_id: { type: 'string', required: true, description: 'Exact Project session id, not a title or native host session id. Use project_read to discover it when needed.' },
} } as const
const saveProperties = {
  instructions: { type: 'string', required: true, description: 'Complete next user supplement based on the current target body: Project requirements or a session assignment, within built-in responsibilities, boundaries and work standards. Preserve unrelated paragraphs and independent local agreements; empty or whitespace-only text clears only this supplement.' },
  expected_revision: { type: 'integer', required: true, description: 'Revision of this exact target read before forming this change. On conflict reconsider the returned current body; do not force an old replacement.' },
} as const
const saveTarget = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', required: true, enum: ['project', 'session'] },
    session_id: { type: 'string', description: 'Required when kind is "session" (omit for "project"). Exact Project session id, not a title or native host session id; use project_read to discover it.' },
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
      description: 'Read current user-supplement instructions and revision for explicit Project or session targets (same Settings value as UI; not editable built-in duties, Memory, or chat). Failures return per target without waking any Agent.',
      parameters: { targets: { type: 'array', required: true, items: { oneOf: [projectTarget, sessionTarget] },
        description: 'Explicit targets to read (never infer session_id from title).' } },
      output: jsonOutputSpec(),
      execute: async (args, exec) => {
        const current = await request(exec)
        const results = []
        for (const target of args.targets as InstructionTarget[]) {
          try {
            exec.signal.throwIfAborted()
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
      description: 'Replace or clear saved Project/session user-supplement instructions using each target’s current body and `expected_revision` (empty text clears only that supplement). Does not alter built-in duties, Permissions, or Memory, nor wake/interrupt running work (takes effect on next request preparation). Returns per-target saved/conflict/failed/unknown outcomes; reread on unknown or conflict rather than forcing old text.',
      parameters: { targets: { type: 'array', required: true, items: saveTarget,
        description: 'Per-target full replacements with current expected_revision.' } },
      output: jsonOutputSpec(),
      execute: async (args, exec) => {
        const current = await request(exec)
        const results = []
        for (const change of args.targets as Array<{ kind: 'project' | 'session'; session_id?: string; instructions: string; expected_revision: number }>) {
          const target: InstructionTarget = change.kind === 'project' ? { kind: 'project' } : { kind: 'session', session_id: change.session_id ?? '' }
          try {
            exec.signal.throwIfAborted()
            if (change.kind === 'project' && change.session_id !== undefined) throw new Error('project 目标不能提供 session_id。')
            if (change.kind === 'session' && (!change.session_id || !change.session_id.trim())) throw new Error('session 目标必须提供 session_id。')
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
