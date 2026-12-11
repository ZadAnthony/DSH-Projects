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
    source_host_session_id: { type: 'string' as const, description: 'Exact native session id within this Project.' },
    source_message_id: {
      type: 'string' as const, description: 'Exact native message id; use this or source_tool_call_id.'
    },
    source_tool_call_id: {
      type: 'string' as const, description: 'Exact native tool call id; use this or source_message_id.'
    },
  };
}
export function installProjectTools(agent: Agent, runtime: ProjectToolRuntime, installationRole: 'main' | 'execution' = 'main'): () => void {
  const disposers: Array<() => unknown> = [];
  const communicationInvocations = new WeakMap<object, ToolInvocationSource>();
  try {
    disposers.push(agent.ctx.tools.register(strictTool(defineTool({
      name: 'project_read',
      description: 'Read Project membership, board, and legacy deliveries directory, or query one v2 delivery receipt (`operation_ref` or `delivery_id`, never both or with a native locator), or read one exact native source. Session rows include `link` and Markdown mention for that stable logical session ID (`mention` opens the current session, not a delivery receipt). Transport receipt does not prove processing, reply, or completion; query `project_history` for details.',
      parameters: { ...sourceParameters(), operation_ref: { type: 'string', description: 'Original `operation_ref` from `project_send_message`; queries status without resending.' }, delivery_id: { type: 'string', description: 'Incoming `deliveryId` from `project-delivery`; queries that v2 receipt.' } }, output: jsonOutputSpec(), execute: async (args, exec) => {
        const value = await runtime.readProject(exec, args);
        if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.hasOwn(value, 'source')) return value;
        const source = historyResultForModel(value.source);
        return source === value.source ? value : { ...value, source } as JsonValue;
      },
    }))));
    if (installationRole === 'main') disposers.push(agent.ctx.tools.register(strictTool(defineTool({
      name: 'project_create_session',
      description: 'Main-session only: create an empty execution session with a title and optional user-supplement `instructions` (omitted or empty leaves none). Does not send work or run a model; returns target id, link, and escaped Markdown `mention` (remains created if later work fails). Reuse suitable existing sessions.',
      parameters: { title: { type: 'string', required: true }, instructions: { type: 'string', description: 'Optional user supplement for this session assignment.' } },
      output: jsonOutputSpec(), execute: (args, exec) => runtime.createProjectSession(exec, args),
    }))));
    disposers.push(agent.ctx.tools.register(strictTool(defineTool({
      name: 'project_send_message',
      description: 'Send to one Project session (`target_session_id`) or reply to a received communication (`reply_to_delivery_id`, never both) with at least one nonblank `message`, `user_message_refs` (verified human-user messages/parts, forwarded verbatim when capacity allows), or `context_refs` (related context entries, supplied as saved-part references). Preserves list order; any unavailable ref fails the send. Archived execution sessions accept saved messages without waking. On unknown/cancelled outcome, check `project_read` with `operation_ref` rather than resending. Delivery/wakeup does not prove reply or completion.',
      parameters: {
        ...(installationRole === 'main' ? { delivery_mode: { type: 'string' as const, enum: ['queued', 'direct'], description: 'queued (default) waits for the next turn; direct steers at the next consumable step after current model/tool calls finish (not Stop or in-flight injection). Inspect receipt if raced with Stop.' } } : {}),
        target_session_id: { type: 'string', description: 'Recipient session ID for a new message (omit when replying).' },
        reply_to_delivery_id: { type: 'string', description: 'Received delivery ID to reply to its original sender (omit target_session_id).' },
        message: { type: 'string' },
        user_message_refs: { type: 'array', items: communicationSourceParameter(false) },
        context_refs: { type: 'array', items: communicationSourceParameter(true) },
      },
      output: jsonOutputSpec(), execute: (args, exec) => {
        const source = projectInvocationPort.get(exec);
        if (source !== undefined) communicationInvocations.set(exec, source);
        return runtime.sendProjectMessage(exec, validateSendArgs(args));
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
    disposers.push(installProjectHistoryTools(agent, runtime));
  }
  catch (error) {
    for (const dispose of disposers.toReversed())
      dispose();
    throw error;
  }
  return () => { for (const dispose of disposers.toReversed())
    dispose(); };
}
/** The exact read-only History capability is shared by work and the isolated Memory Bot. */
export function installProjectHistoryTools(agent: Agent, runtime: Pick<ProjectToolRuntime, 'history' | 'readHistoryContent' | 'prepareHistoryRead'>,
  prepareResult?: (value: unknown, exec: ToolRunContext) => ReturnType<ToolDefinition['execute']>): () => void {
  const historyContent = new WeakMap<Readonly<ToolExecution>, PreparedProjectHistoryContent>();
  const pager = new ToolReadPager(agent);
  const history = defineTool({
      name: 'project_history',
      description: 'Read original visible Project chat without waking a model. ' + PROJECT_HISTORY_RECORD_VERSIONS + ' `search` uses its list cursor/filters; `read` takes a returned `source` (including communication-part) or `source_host_session_id` + one message/tool id (no mixing); `read_content` pages a body (`limit` up to 16384, default 4096 Unicode code points) using returned stable source or communication part (`record`, `delivery_id`, `snapshot_version=1`, `part_id`). Continue body with its own `next_cursor` (retry `same_page_cursor` if retained); partial page != complete read. Retains verified attachment read paths, distinct human-user vs Agent identity, and excludes internal instructions/reasoning.',
      parameters: {
        action: { type: 'string', required: true, enum: ['search', 'read', 'read_content'] },
        session_ids: { type: 'array', items: { type: 'string' }, description: "search: logical Project session IDs (native source.sessionId); may span multiple carriers; omitted means caller's authorized scope." },
        host_session_ids: { type: 'array', items: { type: 'string' }, description: 'search: native carrier IDs (native source.hostSessionId, not logical session IDs) to narrow scope; never grant extra access.' },
        producer: { type: 'string', description: 'search: exact sourceKind (user, model, project-delivery, tool).' },
        record_kinds: { type: 'array', items: { type: 'string' }, description: 'search: exact item.kind event names (e.g. user/message, assistant/message); messageGroup.versionsCursor opens all saved stages.' },
        time_field: { type: 'string', enum: ['recorded'], description: 'Native event append/record time filter basis for from_time/to_time.' },
        from_time: { type: 'string', description: 'Inclusive ISO timestamp with timezone (recorded time).' },
        to_time: { type: 'string', description: 'Inclusive ISO timestamp with timezone (recorded time).' },
        speaker: { type: 'string', enum: ['user', 'assistant', 'project-delivery', 'system', 'tool', 'unknown'], description: 'search: visible speaker; does not deduplicate distinct human inputs.' },
        keyword: { type: 'string', description: 'search: literal case-insensitive substring, not semantic search; ordered by recorded-time/source order, not relevance.' },
        limit: { type: 'integer', description: `search: 1–${PROJECT_HISTORY_LIMIT_MAX} (default ${PROJECT_HISTORY_DEFAULT_LIMIT}); read_content: 1–${NATIVE_CONTENT_LIMIT_MAX} (default ${NATIVE_CONTENT_DEFAULT_LIMIT}).` },
        cursor: { type: 'string', description: 'search: nextCursor or messageGroup.versionsCursor; read_content: body page cursor.' },
        ...sourceParameters(),
        before: { type: 'integer', enum: Array.from({ length: PROJECT_HISTORY_CONTEXT_MAX + 1 }, (_, index) => index), description: `read: 0–${PROJECT_HISTORY_CONTEXT_MAX} entries before target (default 1; 0/omit for saved parts).` },
        after: { type: 'integer', enum: Array.from({ length: PROJECT_HISTORY_CONTEXT_MAX + 1 }, (_, index) => index), description: `read: 0–${PROJECT_HISTORY_CONTEXT_MAX} entries after target (default 1; 0/omit for saved parts).` },
        source: communicationSourceParameter(true),
        record: communicationRecordSchema(),
        delivery_id: { type: 'string' }, snapshot_version: { type: 'integer', const: 1 }, part_id: { type: 'string' },
      },
      output: { schema: { type: 'json' }, render: (_args, value) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value) && (value.format === 'projects-communication-content/v1' || value.format === 'projects-native-content/v1')) {
          return renderProjectHistoryContentPage(value as unknown as ProjectHistoryContentPage);
        }
        return [{ type: 'text', text: JSON.stringify(value) }];
      } },
      execute: async (input, exec) => {
        const args = validateHistoryArgs(input as unknown as HistoryArgs);
        if (args.action !== 'read_content') return historyResultForModel(await runtime.history(exec, args)) as JsonValue;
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
    const input = validateHistoryArgs(args as unknown as HistoryArgs);
    if (input.action !== 'search' || runtime.prepareHistoryRead === undefined) return { value: await history.execute(args, exec) as JsonValue };
    const { value, reread } = await runtime.prepareHistoryRead(exec, input);
    return { value: historyResultForModel(value) as JsonValue,
      ...(reread === undefined ? {} : { reread: async (next: ToolRunContext) => historyResultForModel(await reread(next)) as JsonValue }) };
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
