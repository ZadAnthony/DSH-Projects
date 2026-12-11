import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { jsonOutputSpec, jsonValue } from '../../sources/tool-result-retention.ts'
import type { ScheduleRequest } from './contract.ts'
import type { ProjectScheduleService } from './service.ts'
import { nextScheduleTime } from './timing.ts'

const TIME_ZONE = { type: 'string', required: true, description: 'IANA timezone.' } as const
const LOCAL_TIME = { type: 'string', required: true, description: 'Local HH:mm:ss.' } as const
const RULE = { oneOf: [
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'at' },
    date: { type: 'string', required: true, description: 'Future local YYYY-MM-DD date.' },
    time: LOCAL_TIME, timeZone: TIME_ZONE,
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'after' },
    afterSeconds: { type: 'integer', required: true, description: 'Positive safe integer seconds from save; runs once.' }, timeZone: TIME_ZONE,
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'every' },
    everySeconds: { type: 'integer', required: true, description: 'Safe integer seconds between runs (>= 60).' }, timeZone: TIME_ZONE,
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'daily' }, time: LOCAL_TIME, timeZone: TIME_ZONE,
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'weekly' }, time: LOCAL_TIME, timeZone: TIME_ZONE,
    weekdays: { type: 'array', required: true, description: 'Non-empty weekdays: 1=Mon..7=Sun.', items: { type: 'integer', enum: [1, 2, 3, 4, 5, 6, 7] } },
  } },
  { type: 'object', additionalProperties: false, properties: {
    kind: { type: 'string', required: true, const: 'cron' },
    expression: { type: 'string', required: true, description: '5-field cron: min hour dom month dow.' }, timeZone: TIME_ZONE,
  } },
] } as const
const SAVE_INPUT = {
  type: 'object',
  additionalProperties: false,
  description: 'Omit both id and expectedRevision to create; provide both (keeping original sessionId) to edit.',
  properties: {
    id: { type: 'string', description: 'Existing schedule.id from list (edit only; pair with expectedRevision).' },
    expectedRevision: { type: 'integer', description: 'Latest schedule.revision from list (edit only; pair with id; stale returns conflict).' },
    sessionId: { type: 'string', required: true, description: 'Exact targets[].id from project_schedule_list, not hostSessionId or title. Main manages Project work sessions; execution manages only itself.' },
    title: { type: 'string', required: true, description: 'Non-blank schedule name.' },
    prompt: { type: 'string', required: true, description: 'Authorized task sent to the target session on each run; preserve actual sources, scope, and paths.' },
    enabled: { type: 'boolean', required: true, description: 'Automatic enabled state (true enables future runs when Host is available; does not run now).' },
    rule: { ...RULE, required: true, description: 'Schedule rule (timeZone: actual requested IANA timezone e.g. Asia/Taipei or UTC; time: local HH:mm:ss with optional 1–3 fractional digits).' },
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
      description: 'Read manageable schedule targets, saved configs, `time.nextAt` (UTC when `time.kind` is `future`), and `native.timing` (`plannedAt`/`triggeredAt`/`requestedAt`/`queuedAt`/`claimedAt`/`processingStartedAt`; fields in `unknownFields` remain unknown). Main sees Project work sessions; execution sees only itself. Does not wake models.',
      parameters: {}, output: output(), execute: (_args, exec) => call(exec, value => value.service.read(value.request)),
    })))
    const save = defineTool({ name: 'project_schedule_save_config',
      description: 'Create or edit a Project schedule (`input_json` as a structured object; select `sessionId` from `project_schedule_list`). Omit `id`/`expectedRevision` to create; provide both and keep `sessionId` to edit (same normalized rule keeps `anchorAt`; new rule recalculates it). Saving updates config only and returns `time.nextAt` (UTC when `time.kind` is `future`); call `project_schedule_list` only when you also need dispatch or run status, and report config, pending-input, and persistence outcomes separately.',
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
    // 旧会话可能继续生成原字符串参数；仅在此解码，仍经过当前参数和业务验证。
    save.execute = async (args, exec) => {
      exec.signal.throwIfAborted()
      if (args !== null && typeof args === 'object' && !Array.isArray(args)
        && 'input_json' in args && typeof args.input_json === 'string') {
        return executeSave({ ...args, input_json: JSON.parse(args.input_json) }, exec)
      }
      return executeSave(args, exec)
    }
    disposers.push(agent.ctx.tools.register(save))
    disposers.push(agent.ctx.tools.register(defineTool({ name: 'project_schedule_set_enabled',
      description: 'Toggle `enabled` for an existing schedule and reconcile its not-started inputs. Report config, pending, and persistence outcomes separately; does not affect running turns or Host connection.',
      parameters: { schedule_id: { type: 'string', required: true }, enabled: { type: 'boolean', required: true }, expected_revision: { type: 'integer', required: true } }, output: output(),
      execute: (args, exec) => call(exec, value => value.service.setEnabled(value.request, args.schedule_id, args.enabled, args.expected_revision)),
    })))
    disposers.push(agent.ctx.tools.register(defineTool({ name: 'project_schedule_remove_config',
      description: 'Delete a saved schedule config (`expected_revision`) and cancel its not-started inputs without deleting run history or sessions.',
      parameters: { schedule_id: { type: 'string', required: true }, expected_revision: { type: 'integer', required: true } }, output: output(),
      execute: (args, exec) => call(exec, value => value.service.remove(value.request, args.schedule_id, args.expected_revision)),
    })))
    disposers.push(agent.ctx.tools.register(defineTool({ name: 'project_schedule_run_now',
      description: 'Trigger an authorized existing schedule once now on its target session for an explicit user request (does not alter automatic plan). Report admission and persistence without retrying automatically.',
      parameters: { schedule_id: { type: 'string', required: true }, expected_revision: { type: 'integer', required: true } }, output: output(),
      execute: (args, exec) => call(exec, value => value.service.runNow(value.request, {
        scheduleId: args.schedule_id, expectedRevision: args.expected_revision, requestId: 'schedule-tool:' + exec.callId,
      })),
    })))
  } catch (error) { for (const dispose of disposers.reverse()) dispose(); throw error }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
