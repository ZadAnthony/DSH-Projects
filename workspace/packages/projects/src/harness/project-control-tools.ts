/** 主会话基于可核用户原话，停止本项目指定执行会话的真实当前轮。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { jsonOutputSpec } from '../sources/tool-result-retention.ts'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { decodeNativeEventSource } from '../shared/native-source.ts'
import { resolveSourceHandleInput, sessionSourceHandles } from '../sources/source-handles.ts'
import type { NativeProjectSource } from '../sources/source-reader.ts'

export type StopExecutionUserSource = Extract<NativeProjectSource, { kind: 'message' | 'native-event' }>

export interface StopExecutionArgs {
  readonly execution_session_id: string
  readonly source_handle?: string
  readonly original_source?:
    | string
    | { readonly source_handle: string }
    | { readonly host_session_id: string; readonly message_id: string }
    | StopExecutionUserSource
}
export interface NativeProjectRun {
  readonly turn: number
  readonly startSeq: number
}
export interface NativeProjectStopResult {
  readonly kind: 'stopped' | 'failed' | 'unconfirmed' | 'no-current-run'
  /** sent 只证明调用了原生取消入口，不证明停止或唯一因果。 */
  readonly request: 'not-sent' | 'sent' | 'unknown'
  readonly run?: NativeProjectRun
  readonly observed?: { readonly endSeq: number; readonly endedAt: number; readonly reason: TurnEndReason }
  readonly message: string
}
export interface ProjectControlCall {
  readonly projectId: string
  readonly sessionId: string
  readonly hostSessionId: string
  readonly role: 'main' | 'execution' | 'memory'
}
export interface ProjectControlTarget {
  readonly projectId: string
  readonly sessionId: string
  readonly hostSessionId: string
  readonly role: 'main' | 'execution' | 'memory'
}
export interface ProjectControlPorts {
  readonly ctx: Context
  /** 必须核对真实 live caller、工具执行上下文和当前项目归属。 */
  resolveCall(exec: ToolRunContext): Promise<ProjectControlCall>
  /** 从本项目原始消息读取；不可读、Agent来源和系统来源均不能认作用户原话。 */
  readUserSource(projectId: string, source: StopExecutionUserSource, signal: AbortSignal): Promise<{
    readonly readable: boolean; readonly isUserDecision: boolean; readonly text?: string
  }>
  readTarget(projectId: string, sessionId: string): Promise<ProjectControlTarget | undefined>
  /** 最后一个 await 后同步核对 caller/target 绑定及正常生命周期，不得冷恢复目标。 */
  assertCurrent(call: ProjectControlCall, target: ProjectControlTarget): void
}
export interface ProjectStopExecutionResult extends NativeProjectStopResult {
  readonly requestedSessionId: string
  readonly target?: ProjectControlTarget
  readonly originalUserSource?: StopExecutionUserSource
  readonly originalUserText?: string
}

/** 只从原生日志读取未闭合轮，不把 running/idle 或某次历史结束当本次当前轮。 */
export function currentNativeProjectRun(events: readonly SessionEvent[]): NativeProjectRun | undefined {
  let current: NativeProjectRun | undefined
  for (const event of events) {
    if (event.type === 'turn/start') current = { turn: event.data.turn, startSeq: event.seq }
    else if (event.type === 'turn/end' && event.data.turn === current?.turn) current = undefined
  }
  return current
}

/** 监听后同步锁定当前轮并取消；只等这个轮的原生终态，不跟随后续活动。 */
export async function requestNativeProjectStop(ctx: Context, agent: Agent, signal: AbortSignal): Promise<NativeProjectStopResult> {
  if (signal.aborted) return { kind: 'unconfirmed', request: 'not-sent', message: '调用已中断，未发出停止请求。' }
  if (ctx.agents.get(agent.id) !== agent) return { kind: 'unconfirmed', request: 'not-sent', message: '目标原生活动已失效，未发出停止请求。' }
  const run = currentNativeProjectRun(agent.session.snapshotEvents())
  if (run === undefined) return { kind: 'no-current-run', request: 'not-sent', message: '目标没有已打开的当前运行；没有唤醒或恢复会话。' }

  type Observation = { kind: 'end'; event: SessionEvent<'turn/end'> } | { kind: 'unconfirmed'; message: string }
  const done = Promise.withResolvers<Observation>()
  const disposeEvent = ctx.on('session/event', (session, event) => {
    if (session === agent.session && event.type === 'turn/end' && event.data.turn === run.turn && event.seq > run.startSeq) {
      done.resolve({ kind: 'end', event })
    }
  })
  const disposeAgent = ctx.on('agent/disposed', ({ agent: subject }) => {
    if (subject === agent) done.resolve({ kind: 'unconfirmed', message: '目标已卸载，未观察到原目标轮终态。' })
  })
  const aborted = (): void => { done.resolve({ kind: 'unconfirmed', message: '停止请求已发出，但本次观察已中断；目标轮停止尚未确认。' }) }
  signal.addEventListener('abort', aborted, { once: true })
  try {
    // 到 cancel 之间没有 await；保留 inbox，与原生用户 Stop 一致。
    try { agent.cancel({ kind: 'user' }, { keepInbox: true }) }
    catch (error) { return { kind: 'unconfirmed', request: 'unknown', run, message: `取消调用失败，实际停止未知：${errorText(error)}` } }
    const observation = await done.promise
    if (observation.kind === 'unconfirmed') return { kind: 'unconfirmed', request: 'sent', run, message: observation.message }
    const observed = { endSeq: observation.event.seq, endedAt: observation.event.time, reason: observation.event.data.reason }
    if (observed.reason.kind === 'aborted') return { kind: 'stopped', request: 'sent', run, observed,
      message: '原目标轮已记录中断；已发出取消请求，但该事实不证明本调用是唯一停止原因。已发生的操作未回滚，后续消息和定时按原规则处理。' }
    return { kind: 'unconfirmed', request: 'sent', run, observed,
      message: `原目标轮已以 ${observed.reason.kind} 结束，未确认由 Stop 中断；已发生操作的范围仍须核对。` }
  } finally {
    signal.removeEventListener('abort', aborted)
    disposeEvent(); disposeAgent()
  }
}

/** 核对可追溯用户原话及本项目 execution ID 后，调用原生停止；既有授权不因跨轮失效。 */
export async function stopProjectExecution(exec: ToolRunContext, args: StopExecutionArgs, ports: ProjectControlPorts): Promise<ProjectStopExecutionResult> {
  const base = { requestedSessionId: args.execution_session_id }
  const failed = (message: string): ProjectStopExecutionResult => ({ ...base, kind: 'failed', request: 'not-sent', message })
  try {
    const call = await ports.resolveCall(exec)
    if (call.role !== 'main') return failed('只有本项目主会话可以按用户要求停止其它执行会话。')
    if (!args.execution_session_id?.trim()) {
      return failed('需要真实执行会话 ID 和明确用户要求的原始消息定位。')
    }
    const originalUserSource = normalizeStopOriginalSource(args, exec.agent === undefined ? undefined : sessionSourceHandles(exec.agent))
    if (originalUserSource === undefined) {
      return failed('需要真实执行会话 ID 和明确用户要求的原始消息定位。')
    }
    const original = await ports.readUserSource(call.projectId, originalUserSource, exec.signal)
    if (!original.readable) return failed('指定原消息不存在或当前不可读，无法核对用户原话。')
    if (!original.isUserDecision) return failed('指定原消息不是人类用户说话者的消息（系统、Agent 或转达消息不能作为停止依据）。')
    if (!original.text?.trim()) return failed('指定原消息正文为空，无法确认明确的停止要求。')
    const target = await ports.readTarget(call.projectId, args.execution_session_id)
    if (target === undefined || target.projectId !== call.projectId || target.sessionId !== args.execution_session_id || target.role !== 'execution') {
      return failed('目标已失效、无法访问，或不是本项目的执行会话；没有恢复或重建目标。')
    }
    ports.assertCurrent(call, target)
    const agent = ports.ctx.agents.get(SessionId(target.hostSessionId))
    const result: NativeProjectStopResult = agent === undefined
      ? { kind: 'no-current-run', request: 'not-sent', message: '目标当前没有已连接运行；没有为停止而启动或恢复会话。' }
      : await requestNativeProjectStop(ports.ctx, agent, exec.signal)
    return { ...base, ...result, target, originalUserSource, originalUserText: original.text }
  } catch (error) {
    if (error instanceof ToolArgsError) throw error
    return failed(`停止未执行：${errorText(error)}`)
  }
}

export interface ProjectControlToolRuntime { stopExecution(exec: ToolRunContext, args: StopExecutionArgs): Promise<JsonValue> }

/** 注册定向 Stop；权限、原话和目标在实际调用时核对，不依赖目标模型收信。 */
export function installProjectControlTools(agent: Agent, runtime: ProjectControlToolRuntime, installationRole: 'main' | 'execution' = 'main'): () => void {
  if (installationRole !== 'main') return () => {}
  const sourceHandles = sessionSourceHandles(agent)
  return agent.ctx.tools.register(defineTool({
    name: 'project_stop_execution',
    description: 'Main only: stop an execution session’s current turn on an explicit user request (pass verified human-user `source_handle` or `original_source`). Does not roll back writes or delete sessions; report returned observation.',
    parameters: {
      execution_session_id: { type: 'string', required: true, description: 'Execution session ID.' },
      source_handle: { type: 'string', description: 'Short handle ("H1") for the original human-user message (alternative to original_source).' },
      original_source: {
        description: 'Original human-user message locator: short handle ("H1"/{source_handle}), NativeEventSource, or legacy { host_session_id, message_id }.',
        oneOf: [
          { type: 'string' },
          {
            type: 'object',
            additionalProperties: true,
            properties: {
              kind: { type: 'string', enum: ['native-event', 'message'] },
              source_handle: { type: 'string' },
              host_session_id: { type: 'string' },
              message_id: { type: 'string' },
            },
          },
        ],
      },
    },
    output: jsonOutputSpec(),
    execute: (args, exec) => {
      if (args.source_handle !== undefined && args.original_source !== undefined) {
        throw new ToolArgsError(['Provide either source_handle or original_source, not both.'])
      }
      if (args.source_handle === undefined && args.original_source === undefined) {
        throw new ToolArgsError(['Provide source_handle (e.g. "H1") or original_source (NativeEventSource or { host_session_id, message_id }) for the explicit user stop request.'])
      }
      const resolved = args.source_handle !== undefined
        ? resolveSourceHandleInput(args.source_handle, sourceHandles, 'source_handle')
        : resolveSourceHandleInput(args.original_source, sourceHandles, 'original_source')
      const normalized = normalizeStopSourceValue(resolved)
      if (normalized === undefined) {
        throw new ToolArgsError(['original_source: pass a valid source_handle ("H1"), NativeEventSource, or { host_session_id, message_id }.'])
      }
      return runtime.stopExecution(exec, {
        execution_session_id: args.execution_session_id,
        original_source: normalized,
      })
    },
  }))
}

function normalizeStopOriginalSource(
  args: StopExecutionArgs,
  registry: ReturnType<typeof sessionSourceHandles> | undefined,
): StopExecutionUserSource | undefined {
  if (args.source_handle !== undefined && args.original_source !== undefined) {
    throw new ToolArgsError(['Provide either source_handle or original_source, not both.'])
  }
  const raw = args.source_handle !== undefined
    ? resolveSourceHandleInput(args.source_handle, registry, 'source_handle')
    : args.original_source !== undefined
      ? resolveSourceHandleInput(args.original_source, registry, 'original_source')
      : undefined
  return normalizeStopSourceValue(raw)
}

function normalizeStopSourceValue(raw: unknown): StopExecutionUserSource | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (record.kind === 'native-event') {
    try {
      return decodeNativeEventSource(record)
    } catch (error) {
      throw new ToolArgsError([`original_source: invalid NativeEventSource (${errorText(error)}); copy it unchanged or pass source_handle ("H1").`])
    }
  }
  if (record.kind === 'message') {
    if (typeof record.hostSessionId === 'string' && record.hostSessionId.trim()
      && typeof record.messageId === 'string' && record.messageId.trim()) {
      return { kind: 'message', hostSessionId: record.hostSessionId, messageId: record.messageId }
    }
    return undefined
  }
  if (typeof record.host_session_id === 'string' && record.host_session_id.trim()
    && typeof record.message_id === 'string' && record.message_id.trim()) {
    return { kind: 'message', hostSessionId: record.host_session_id, messageId: record.message_id }
  }
  return undefined
}

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error) }
