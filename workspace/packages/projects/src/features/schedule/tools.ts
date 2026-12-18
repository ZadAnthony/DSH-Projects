import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { jsonOutputSpec, jsonValue } from '../../sources/tool-result-retention.ts'
import type { ScheduleRequest } from './contract.ts'
import type { ProjectScheduleService } from './service.ts'
import { nextScheduleTime } from './timing.ts'

const TIME_ZONE = { type: 'string', required: true } as const
const LOCAL_TIME = { type: 'string', required: true } as const
const RULE = { oneOf: [
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'at' },
    date: { type: 'string', required: true },
    time: LOCAL_TIME, timeZone: TIME_ZONE,
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'after' },
    afterSeconds: { type: 'integer', required: true }, timeZone: TIME_ZONE,
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'every' },
    everySeconds: { type: 'integer', required: true }, timeZone: TIME_ZONE,
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'daily' }, time: LOCAL_TIME, timeZone: TIME_ZONE,
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'weekly' }, time: LOCAL_TIME, timeZone: TIME_ZONE,
    weekdays: { type: 'array', required: true, items: { type: 'integer', enum: [1, 2, 3, 4, 5, 6, 7] } },
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'cron' },
    expression: { type: 'string', required: true }, timeZone: TIME_ZONE,
  } },
] } as const
const SAVE_INPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', description: 'Edit only (pair with expectedRevision).' },
    expectedRevision: { type: 'integer', description: 'Edit only (pair with id).' },
    sessionId: { type: 'string', required: true, description: 'targets[].id from project_schedule_list.' },
    title: { type: 'string', required: true },
    prompt: { type: 'string', required: true, description: 'Task prompt sent on each run.' },
    enabled: { type: 'boolean', required: true },
    rule: { ...RULE, required: true, description: 'timeZone: IANA tz; date: YYYY-MM-DD; time: local HH:mm:ss; afterSeconds >0; everySeconds >=60; weekdays: 1=Mon..7=Sun; expression: 5-field cron.' },
  },
} as const

export interface ScheduleToolBindings {
  resolveCall(exec: ToolRunContext): Promise<{ service: ProjectScheduleService; request: ScheduleRequest }>
}
export function installScheduleTools(agent: Agent, bindings: ScheduleToolBindings): () => void {
  const disposers: Array<() => unknown> = []
  const output = jsonOutputSpec
  const call = async (exec: ToolRunContext, action: (value: Awaited<ReturnType<ScheduleToolBindings['resolveCall']>>) => Promise<unknown>): Promise<JsonValue> => {
    exec.signal.throwIfAborted(); const value = await bindings.resolveCall(exec)
    return jsonValue(await action({ ...value, request: { ...value.request, signal: exec.signal } }))
  }
  try {
    disposers.push(agent.ctx.tools.register(defineTool({ name: 'project_schedule_list',
      description: 'List schedule targets, saved configs, `time.nextAt`, and `native.timing` without waking models (main sees Project; execution sees self).',
      parameters: {}, output: output(), isConcurrencySafe: () => true, execute: (_args, exec) => call(exec, value => value.service.read(value.request)),
    })))
    const save = defineTool({ name: 'project_schedule_save_config',
      description: 'Create/edit a schedule (`input_json` structured object; `sessionId` from `project_schedule_list`). Omit `id`+`expectedRevision` to create; provide both to edit. Returns `time.nextAt`; report config, pending, and persistence outcomes separately.',
      parameters: { input_json: { ...SAVE_INPUT, required: true } }, output: output(),
      execute: (args, exec) => {
        const input = args.input_json as { id?: unknown; expectedRevision?: unknown }
        if ((input.id === undefined) !== (input.expectedRevision === undefined)) {
          throw new ToolArgsError(['input_json: omit both id and expectedRevision to create, or provide both to edit'])
        }
        return call(exec, async value => {
          const result = await value.service.save(value.request, args.input_json)
          if (result.kind === 'saved' && result.schedule !== undefined
            && result.schedule.rule !== undefined && typeof result.schedule.anchorAt === 'string' && typeof result.schedule.updatedAt === 'string') {
            return { ...result, time: nextScheduleTime(result.schedule, result.schedule.updatedAt) }
          }
          return result
        })
      },
    })
    const executeSave = save.execute
    // 旧会话可能继续生成原字符串参数；仅在此解码并做清晰错误提示，仍经过当前 Schema 和业务验证。
    save.execute = async (args, exec) => {
      exec.signal.throwIfAborted()
      if (args !== null && typeof args === 'object' && !Array.isArray(args)
        && 'input_json' in args && typeof args.input_json === 'string') {
        let parsed: unknown
        try {
          parsed = JSON.parse(args.input_json)
        } catch (error) {
          throw new ToolArgsError([
            `input_json: invalid JSON string (${error instanceof Error ? error.message : String(error)}); pass a structured schedule config object directly (with sessionId, title, prompt, enabled, rule).`,
          ])
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new ToolArgsError(['input_json: decoded JSON string must be a structured schedule config object with sessionId, title, prompt, enabled, and rule.'])
        }
        return executeSave({ ...args, input_json: parsed }, exec)
      }
      return executeSave(args, exec)
    }
    disposers.push(agent.ctx.tools.register(save))
    disposers.push(agent.ctx.tools.register(defineTool({ name: 'project_schedule_set_enabled',
      description: 'Toggle `enabled` and reconcile not-started inputs; report config, pending, and persistence outcomes separately.',
      parameters: { schedule_id: { type: 'string', required: true }, enabled: { type: 'boolean', required: true }, expected_revision: { type: 'integer', required: true } }, output: output(),
      execute: (args, exec) => call(exec, value => value.service.setEnabled(value.request, args.schedule_id, args.enabled, args.expected_revision)),
    })))
    disposers.push(agent.ctx.tools.register(defineTool({ name: 'project_schedule_remove_config',
      description: 'Delete saved schedule config (`expected_revision`) and cancel not-started inputs (keeps history/sessions).',
      parameters: { schedule_id: { type: 'string', required: true }, expected_revision: { type: 'integer', required: true } }, output: output(),
      execute: (args, exec) => call(exec, value => value.service.remove(value.request, args.schedule_id, args.expected_revision)),
    })))
    disposers.push(agent.ctx.tools.register(defineTool({ name: 'project_schedule_run_now',
      description: 'Run an existing schedule once now for an explicit user request (does not alter plan). Report admission/persistence; never auto-retry.',
      parameters: { schedule_id: { type: 'string', required: true }, expected_revision: { type: 'integer', required: true } }, output: output(),
      execute: (args, exec) => call(exec, value => value.service.runNow(value.request, {
        scheduleId: args.schedule_id, expectedRevision: args.expected_revision, requestId: 'schedule-tool:' + exec.callId,
      })),
    })))
  } catch (error) { for (const dispose of disposers.reverse()) dispose(); throw error }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
