/** 工作模型的有限项目信息维护和只读用量入口；不暴露通用设置或生命周期写权限。 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { jsonOutputSpec, jsonValue, strictTool } from '../sources/tool-result-retention.ts'
import type { ProjectSessionRole, ProjectUpdateResult } from '../records/records-types.ts'
import type { ProjectUsageQuery, ProjectUsageResult } from '../features/usage/contract.ts'

interface WorkToolScope { readonly project: { readonly id: string }; readonly role: ProjectSessionRole }
export interface ProjectWorkToolPorts {
  /** 真实caller核对和项目已接纳操作边界均由runtime提供，不接受模型传项目身份。 */
  run<T>(exec: ToolRunContext, toolName: string, action: (scope: WorkToolScope) => Promise<T>): Promise<T>
  updateName(projectId: string, name: string, expectedRevision: number): Promise<ProjectUpdateResult>
  queryUsage(query: ProjectUsageQuery): Promise<ProjectUsageResult>
}
interface RenameArgs { readonly name: string; readonly expected_revision: number }
interface UsageArgs { readonly session_id?: string; readonly model?: ProjectUsageQuery['model']; readonly from?: number; readonly to?: number }

export function installProjectWorkTools(agent: Agent, ports: ProjectWorkToolPorts, installationRole: 'main' | 'execution'): () => void {
  const disposers: Array<() => unknown> = []
  try {
    if (installationRole === 'main') disposers.push(agent.ctx.tools.register(strictTool(defineTool({
      name: 'project_rename',
      description: 'Main session only: rename this Project using `expected_revision` from `project_read`. Reread on conflict instead of forcing stale updates.',
      parameters: {
        name: { type: 'string', required: true, description: 'Non-empty Project name.' },
        expected_revision: { type: 'integer', required: true, description: 'Current project.revision from project_read.' },
      }, output: jsonOutputSpec(),
      execute: async (input, exec) => {
        const args = input as RenameArgs
        if (!args.name.trim() || !Number.isSafeInteger(args.expected_revision) || args.expected_revision < 1) throw new ToolArgsError(['A nonempty name and positive safe expected_revision are required.'])
        return ports.run(exec, 'project_rename', async scope => {
          if (scope.role !== 'main') throw new ToolArgsError(['Only the current Project main session may rename its Project.'])
          exec.signal.throwIfAborted()
          return json(await ports.updateName(scope.project.id, args.name, args.expected_revision))
        })
      },
    }))))
    disposers.push(agent.ctx.tools.register(strictTool(defineTool({
      name: 'project_usage',
      description: 'Read reported token/cost usage for this Project without waking any Agent (omitted filters cover the Project). Preserve missing/unknown fields and attribution.',
      parameters: {
        session_id: { type: 'string', description: 'Optional logical Project session id (not host carrier id).' },
        model: { description: 'Optional provider/model route or "unattributed".', oneOf: [
          { type: 'object', additionalProperties: false, properties: {
            provider: { type: 'string', required: true }, model: { type: 'string', required: true },
          } },
          { type: 'string', enum: ['unattributed'] },
        ] },
        from: { type: 'integer', description: 'Inclusive Unix ms (report/end time).' },
        to: { type: 'integer', description: 'Exclusive Unix ms.' },
      }, output: jsonOutputSpec(),
      execute: async (input, exec) => {
        const args = input as UsageArgs
        return ports.run(exec, 'project_usage', async scope => {
          if (scope.role !== 'main' && scope.role !== 'execution') throw new ToolArgsError(['Only Project work sessions may query Project usage.'])
          exec.signal.throwIfAborted()
          return json(await ports.queryUsage({ projectId: scope.project.id,
            ...(args.session_id === undefined ? {} : { sessionId: args.session_id }),
            ...(args.model === undefined ? {} : { model: args.model }),
            ...(args.from === undefined ? {} : { from: args.from }), ...(args.to === undefined ? {} : { to: args.to }),
          }))
        })
      },
    }))))
  } catch (error) { for (const dispose of disposers.toReversed()) dispose(); throw error }
  return () => { for (const dispose of disposers.toReversed()) dispose() }
}

const json = jsonValue
