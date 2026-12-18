/** 直接协作与原聊天查询；实际身份由当前原生 Agent 确定。 */
import type { Agent } from '@deepseek-ai/dsh-agent';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import type { ToolDefinition, ToolExecution, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { jsonOutputSpec, strictTool } from '../sources/tool-result-retention.ts';
import type { JsonValue } from '@deepseek-ai/dsh-util-values';
import type { ContentBlock } from '@deepseek-ai/dsh-llm/types';
import { renderProjectHistoryContentPage, PROJECT_HISTORY_DEFAULT_LIMIT, PROJECT_HISTORY_LIMIT_MAX, PROJECT_HISTORY_CONTEXT_MAX, PROJECT_HISTORY_RECORD_VERSIONS } from '../sources/project-history.ts';
import { NATIVE_CONTENT_DEFAULT_LIMIT, NATIVE_CONTENT_LIMIT_MAX } from '../sources/native-content.ts';
import { COMMUNICATION_CONTENT_LIMIT_MAX } from '../communication/content.ts';
import { ToolReadPager, type PreparedToolRead } from '../sources/tool-read-pages.ts';
import { historyResultForModel } from '../sources/model-visible-content.ts';
import {
  clearSessionSourceHandles,
  resolveSourceHandleInput,
  sessionSourceHandles,
  type SessionSourceHandleRegistry,
} from '../sources/source-handles.ts';
import type { ProjectHistoryContentPage, ProjectHistoryContentRequest } from '../sources/project-history.ts';
import { communicationSourceParameter, communicationRecordSchema } from '../communication/source-schema.ts';
import type { ProjectHistorySpeaker } from '../sources/project-history.ts';
import { exact, object, operationReference, validateLocator, validateSendArgs, validateSource } from '../communication/contract.ts';
import type { CommunicationRecordLocator, CommunicationSendArgs, CommunicationSource } from '../communication/types.ts';
import type { ToolInvocationSource } from '../communication/invocation-source.ts';
import { projectInvocationPort } from '../stock/tools/index.ts';
export interface CreateSessionArgs {
  readonly title: string;
  readonly instructions?: string;
}
export interface ReadProjectArgs {
  readonly source_host_session_id?: string;
  readonly source_message_id?: string;
  readonly source_tool_call_id?: string;
  readonly operation_ref?: string;
  readonly delivery_id?: string;
}
export interface SendMessageArgs extends CommunicationSendArgs {
}
export interface HistoryArgs extends ReadProjectArgs {
  readonly action: 'search' | 'read' | 'read_content';
  readonly source?: CommunicationSource;
  readonly record?: CommunicationRecordLocator;
  readonly snapshot_version?: 1;
  readonly part_id?: string;
  readonly session_ids?: string[];
  readonly host_session_ids?: string[];
  readonly producer?: string;
  readonly record_kinds?: string[];
  readonly time_field?: 'recorded';
  readonly from_time?: string;
  readonly to_time?: string;
  readonly speaker?: ProjectHistorySpeaker;
  readonly keyword?: string;
  readonly limit?: number;
  readonly cursor?: string;
  /** Temporary serialized-result continuation; never a query or body cursor. */
  readonly result_cursor?: string;
  readonly before?: number;
  readonly after?: number;
}
export interface PreparedProjectHistoryContent {
  readonly page: ProjectHistoryContentPage;
  /** 闭包使用本次实际读取的同一预算及可信spill owner，不重新读设置。 */
  finalize(retained: readonly ContentBlock[]): ContentBlock[];
}
export interface ProjectToolRuntime {
  readProject(exec: ToolRunContext, args: ReadProjectArgs): Promise<JsonValue>;
  createProjectSession(exec: ToolRunContext, args: CreateSessionArgs): Promise<JsonValue>;
  sendProjectMessage(exec: ToolRunContext, args: SendMessageArgs): Promise<JsonValue>;
  history(exec: ToolRunContext, args: HistoryArgs): Promise<JsonValue>;
  prepareHistoryRead?(exec: ToolRunContext, args: HistoryArgs): Promise<PreparedToolRead>;
  readHistoryContent(exec: ToolRunContext, args: ProjectHistoryContentRequest): Promise<PreparedProjectHistoryContent>;
}
function sourceParameters() {
  return {
    source_host_session_id: { type: 'string' as const, description: 'Native host session id in this Project.' },
    source_message_id: { type: 'string' as const, description: 'Native message id (exclusive with source_tool_call_id).' },
    source_tool_call_id: { type: 'string' as const, description: 'Native tool call id (exclusive with source_message_id).' },
  };
}
export function installProjectTools(agent: Agent, runtime: ProjectToolRuntime, installationRole: 'main' | 'execution' = 'main'): () => void {
  const disposers: Array<() => unknown> = [];
  const communicationInvocations = new WeakMap<object, ToolInvocationSource>();
  const sourceHandles = sessionSourceHandles(agent);
  try {
    disposers.push(agent.ctx.tools.register(strictTool(defineTool({
      name: 'project_read',
      description: 'Read Project membership, board, and deliveries, or query one v2 delivery receipt (`operation_ref` or `delivery_id`, never both or with native locators), or read one exact native source. Session rows include stable `link` and `mention`. Transport receipt != reply/completion; query `project_history` for details.',
      parameters: {
        ...sourceParameters(),
        operation_ref: { type: 'string', description: 'Original `operation_ref` from `project_send_message` (checks status without resending).' },
        delivery_id: { type: 'string', description: 'Incoming `deliveryId` from `project-delivery`.' },
      },
      output: jsonOutputSpec(), isConcurrencySafe: () => true,
      execute: async (args, exec) => {
        const value = await runtime.readProject(exec, args);
        return annotateProjectReadValue(value, sourceHandles);
      },
    }))));
    if (installationRole === 'main') disposers.push(agent.ctx.tools.register(strictTool(defineTool({
      name: 'project_create_session',
      description: 'Main only: create a separate empty execution session solely for delegating concrete independent work (`title` and optional user-supplement `instructions`). Never call this when the user asks to switch topics, end a phase, or start a new Main conversation—Main Session handoff is handled automatically in the background. Does not send work or wake a model; returns target id, `link`, and `mention`. Reuse suitable existing sessions.',
      parameters: { title: { type: 'string', required: true }, instructions: { type: 'string', description: 'Optional user supplement.' } },
      output: jsonOutputSpec(), execute: (args, exec) => runtime.createProjectSession(exec, args),
    }))));
    disposers.push(agent.ctx.tools.register(strictTool(defineTool({
      name: 'project_send_message',
      description: 'Async delivery to one Project session (`target_session_id`) or reply (`reply_to_delivery_id`, never both) with nonblank `message`, `user_message_refs` (verified human inputs), and/or `context_refs`. Preserves order; replies arrive automatically in a later turn—do not wait, poll, or pre-read queued replies in the same turn. Any missing ref fails the send; archived executions save without waking. On unknown/cancelled outcome, check `project_read` with `operation_ref` instead of resending.',
      parameters: {
        ...(installationRole === 'main' ? { delivery_mode: { type: 'string' as const, enum: ['queued', 'direct'], description: 'queued (default) waits for next turn; direct steers at next consumable step.' } } : {}),
        target_session_id: { type: 'string', description: 'Target session ID (omit when replying).' },
        reply_to_delivery_id: { type: 'string', description: 'Delivery ID to reply to (omit target_session_id).' },
        message: { type: 'string' },
        user_message_refs: { type: 'array', items: communicationSourceParameter(false, true) },
        context_refs: { type: 'array', items: communicationSourceParameter(true, true) },
      },
      output: jsonOutputSpec(), execute: (args, exec) => {
        const source = projectInvocationPort.get(exec);
        if (source !== undefined) communicationInvocations.set(exec, source);
        return runtime.sendProjectMessage(exec, validateSendArgs(resolveSendArgsWithHandles(args, sourceHandles)));
      },
      finalizeContent: (exec, result) => {
        const source = communicationInvocations.get(exec) ?? projectInvocationPort.get(exec);
        if (!result.isError || source === undefined)
          return undefined;
        return [
          ...result.content, {
            type: 'text', text: JSON.stringify({
              operation_ref: operationReference(source), notice: 'Cancellation or tool failure does not prove no delivery occurred. Query this original operation with project_read; do not resend to infer its result.'
            })
          }
        ];
      },
    }))));
    disposers.push(installProjectHistoryTools(agent, runtime, undefined, { sourceHandles }));
  }
  catch (error) {
    clearSessionSourceHandles(agent);
    for (const dispose of disposers.toReversed())
      dispose();
    throw error;
  }
  return () => {
    clearSessionSourceHandles(agent);
    for (const dispose of disposers.toReversed())
      dispose();
  };
}
/** The exact read-only History capability is shared by work and the isolated Memory Bot. */
export function installProjectHistoryTools(
  agent: Agent,
  runtime: Pick<ProjectToolRuntime, 'history' | 'readHistoryContent' | 'prepareHistoryRead'>,
  prepareResult?: (value: unknown, exec: ToolRunContext) => ReturnType<ToolDefinition['execute']>,
  options?: { readonly concurrencySafe?: boolean; readonly sourceHandles?: SessionSourceHandleRegistry },
): () => void {
  const allowParallel = options?.concurrencySafe ?? (prepareResult === undefined);
  const sourceHandles = options?.sourceHandles ?? sessionSourceHandles(agent);
  const projectModelHistory = (value: unknown): JsonValue => {
    const projected = historyResultForModel(value);
    return (sourceHandles === undefined ? projected : sourceHandles.annotateResult(projected)) as JsonValue;
  };
  const historyContent = new WeakMap<Readonly<ToolExecution>, PreparedProjectHistoryContent>();
  const pager = new ToolReadPager(agent);
  const history = defineTool({
      name: 'project_history',
      description: 'Read visible Project chat without waking a model. ' + PROJECT_HISTORY_RECORD_VERSIONS + ' `search`: filter/list cursor; `read`: `source`/handle or `source_host_session_id` + one message/tool id; `read_content`: page body (`limit` 1–16384, default 4096) via stable `source`/handle or communication part (`record`, `delivery_id`, `snapshot_version=1`, `part_id`). Excludes internal instructions/reasoning.',
      parameters: {
        action: { type: 'string', required: true, enum: ['search', 'read', 'read_content'] },
        session_ids: { type: 'array', items: { type: 'string' }, description: "search: logical Project session IDs (native source.sessionId, may span multiple carriers; omit for caller's authorized scope)." },
        host_session_ids: { type: 'array', items: { type: 'string' }, description: 'search: native carrier IDs (native source.hostSessionId, not logical session IDs); never grant extra access.' },
        producer: { type: 'string', description: 'search: sourceKind (user, model, project-delivery, tool).' },
        record_kinds: { type: 'array', items: { type: 'string' }, description: 'search: exact item.kind names (e.g. user/message, assistant/message).' },
        time_field: { type: 'string', enum: ['recorded'], description: 'Time basis for from_time/to_time.' },
        from_time: { type: 'string', description: 'Inclusive ISO timestamp with timezone.' },
        to_time: { type: 'string', description: 'Inclusive ISO timestamp with timezone.' },
        speaker: { type: 'string', enum: ['user', 'assistant', 'project-delivery', 'system', 'tool', 'unknown'], description: 'search: visible speaker.' },
        keyword: { type: 'string', description: 'search: literal case-insensitive substring, not semantic search (space-separated AND terms, "quoted phrase"); ordered by recorded-time/source order, not relevance.' },
        limit: { type: 'integer', description: `search: 1–${PROJECT_HISTORY_LIMIT_MAX} (${PROJECT_HISTORY_DEFAULT_LIMIT}); read_content: 1–${NATIVE_CONTENT_LIMIT_MAX} (${NATIVE_CONTENT_DEFAULT_LIMIT}).` },
        cursor: { type: 'string', description: 'search: nextCursor/versionsCursor; read_content: body cursor.' },
        ...sourceParameters(),
        before: { type: 'integer', enum: Array.from({ length: PROJECT_HISTORY_CONTEXT_MAX + 1 }, (_, index) => index), description: `read: 0–${PROJECT_HISTORY_CONTEXT_MAX} before target (default 1; 0 for saved parts).` },
        after: { type: 'integer', enum: Array.from({ length: PROJECT_HISTORY_CONTEXT_MAX + 1 }, (_, index) => index), description: `read: 0–${PROJECT_HISTORY_CONTEXT_MAX} after target (default 1; 0 for saved parts).` },
        source: communicationSourceParameter(true, sourceHandles !== undefined),
        record: communicationRecordSchema(),
        delivery_id: { type: 'string' }, snapshot_version: { type: 'integer', const: 1 }, part_id: { type: 'string' },
      },
      output: { schema: { type: 'json' }, render: (_args, value) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value) && (value.format === 'projects-communication-content/v1' || value.format === 'projects-native-content/v1')) {
          return renderProjectHistoryContentPage(value as unknown as ProjectHistoryContentPage);
        }
        return [{ type: 'text', text: JSON.stringify(value) }];
      } },
      ...(allowParallel ? { isConcurrencySafe: () => true } : {}),
      execute: async (input, exec) => {
        const args = validateHistoryArgs(resolveHistoryArgsWithHandles(input, sourceHandles));
        if (args.action !== 'read_content') return projectModelHistory(await runtime.history(exec, args));
        const request: ProjectHistoryContentRequest = args.source?.kind === 'native-event'
          ? { source: args.source, ...(args.cursor === undefined ? {} : { cursor: args.cursor }), ...(args.limit === undefined ? {} : { limit: args.limit }) }
          : { record: args.record!, delivery_id: args.delivery_id!, snapshot_version: 1, part_id: args.part_id!,
            ...(args.cursor === undefined ? {} : { cursor: args.cursor }), ...(args.limit === undefined ? {} : { limit: args.limit }) };
        const prepared = await runtime.readHistoryContent(exec, request);
        historyContent.set(exec, prepared);
        return prepared.page as unknown as JsonValue;
      },
      finalizeContent: (exec, result) => {
        const prepared = historyContent.get(exec);
        historyContent.delete(exec);
        if (prepared === undefined) return undefined;
        try {
          return prepared.finalize(result.content);
        } catch (error) {
          // finalizer必须total；保留原错误及真实spill内容，明确本页未完整读出，绝不推进cursor。
          return [...result.content, { type: 'text', text: JSON.stringify({
            communication_content_failure: {
              code: 'COMMUNICATION_CONTENT_CAPACITY_UNAVAILABLE', inline_complete: false,
              ...(prepared.page.format === 'projects-communication-content/v1' ? { delivery_id: prepared.page.delivery_id, part_id: prepared.page.part_id } : { source: prepared.page.source }),
              same_page_cursor: prepared.page.same_page_cursor,
              reason: error instanceof Error ? error.message : String(error),
            },
          }) }];
        }
      },
  });
  const bounded = pager.wrap(history, { cursorField: 'result_cursor', prepare: async (args, exec) => {
    const input = validateHistoryArgs(resolveHistoryArgsWithHandles(args, sourceHandles));
    if (input.action !== 'search' || runtime.prepareHistoryRead === undefined) return { value: await history.execute(args, exec) as JsonValue };
    const { value, reread } = await runtime.prepareHistoryRead(exec, input);
    return { value: projectModelHistory(value),
      ...(reread === undefined ? {} : { reread: async (next: ToolRunContext) => projectModelHistory(await reread(next)) }) };
  } });
  try {
    const dispose = agent.ctx.tools.register(strictTool({
      ...bounded,
      execute: async (args, exec) => {
        if ((args as unknown as HistoryArgs).action === 'read_content') return history.execute(args, exec);
        const value = await bounded.execute(args, exec);
        return prepareResult === undefined ? value : prepareResult(value, exec);
      },
      finalizeContent: (exec, result) => historyContent.has(exec)
        ? history.finalizeContent!(exec, result) : bounded.finalizeContent!(exec, result),
    }));
    return () => { pager.clear(); dispose(); };
  } catch (error) { pager.clear(); throw error; }
}

function annotateProjectReadValue(value: JsonValue, handles: SessionSourceHandleRegistry): JsonValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.hasOwn(value, 'source')) {
    return value;
  }
  const source = historyResultForModel(value.source);
  const projected = source === value.source ? value : { ...value, source };
  return handles.annotateResult(projected) as JsonValue;
}

function resolveSendArgsWithHandles(raw: unknown, handles: SessionSourceHandleRegistry): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  let next: Record<string, unknown> = record;
  const resolveList = (key: 'user_message_refs' | 'context_refs') => {
    const list = record[key];
    if (!Array.isArray(list)) return;
    let changed = false;
    const resolved = list.map((entry, index) => {
      const item = resolveSourceHandleInput(entry, handles, `${key}[${index}]`);
      if (item !== entry) changed = true;
      return item;
    });
    if (changed) {
      if (next === record) next = { ...record };
      next[key] = resolved;
    }
  };
  resolveList('user_message_refs');
  resolveList('context_refs');
  return next;
}

function resolveHistoryArgsWithHandles(raw: unknown, handles: SessionSourceHandleRegistry | undefined): HistoryArgs {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw as HistoryArgs;
  const record = raw as Record<string, unknown>;
  if (!Object.hasOwn(record, 'source') || record.source === undefined) return raw as HistoryArgs;
  const resolved = resolveSourceHandleInput(record.source, handles, 'source');
  return (resolved === record.source ? raw : { ...record, source: resolved }) as HistoryArgs;
}

/** 每种历史动作仅接受自己的定位/游标，避免正文游标被当成列表续页。 */
function validateHistoryArgs(args: HistoryArgs): HistoryArgs {
  const raw = object(args, 'history arguments');
  if (args.action === 'search') {
    validateHistoryLimit(args.limit, PROJECT_HISTORY_LIMIT_MAX, 'search limit');
    exact(raw, ['action', 'session_ids', 'host_session_ids', 'producer', 'record_kinds', 'time_field', 'from_time', 'to_time', 'speaker', 'keyword', 'limit', 'cursor']);
    return args;
  }
  if (args.action === 'read_content') {
    validateHistoryLimit(args.limit, args.source === undefined ? COMMUNICATION_CONTENT_LIMIT_MAX : NATIVE_CONTENT_LIMIT_MAX, 'read_content limit');
    if (args.source !== undefined) {
      exact(raw, ['action', 'source', 'cursor', 'limit']);
      validateSource(args.source);
      if (args.source.kind !== 'native-event') throw new ToolArgsError(['native read_content requires a stable native-event source']);
      return args;
    }
    exact(raw, ['action', 'record', 'delivery_id', 'snapshot_version', 'part_id', 'cursor', 'limit']);
    if (args.record === undefined || args.snapshot_version !== 1 || !args.delivery_id?.trim() || !args.part_id?.trim()) {
      throw new ToolArgsError(['read_content requires record, delivery_id, snapshot_version=1 and part_id']);
    }
    validateLocator(args.record);
    return args;
  }
  exact(raw, ['action', 'source', 'source_host_session_id', 'source_message_id', 'source_tool_call_id', 'before', 'after']);
  const named = args.source_host_session_id !== undefined || args.source_message_id !== undefined || args.source_tool_call_id !== undefined;
  if (args.source !== undefined) {
    if (named) throw new ToolArgsError(['source cannot be combined with named native locators']);
    validateSource(args.source);
    if (args.source.kind === 'communication-part' && ((args.before ?? 0) !== 0 || (args.after ?? 0) !== 0)) {
      throw new ToolArgsError(['a saved communication-part is exact and has no adjacent-message window']);
    }
  } else if (!args.source_host_session_id?.trim() || (args.source_message_id === undefined) === (args.source_tool_call_id === undefined)) {
    throw new ToolArgsError(['read requires one source object or host session plus exactly one native message/tool id']);
  }
  return args;
}


/** Stock Schema supports integer/enum, not minimum/maximum; enforce the documented action range here. */
function validateHistoryLimit(value: number | undefined, maximum: number, name: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > maximum))
    throw new ToolArgsError([`${name} must be an integer between 1 and ${maximum}`]);
}
