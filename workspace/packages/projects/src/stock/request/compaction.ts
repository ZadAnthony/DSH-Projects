/*!
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// MIT; finite summarizer framing from stock DSH 639ed015397290b3745d163aafe02ffee4aa3f84.
// Native BasicCompactionEngine still owns selection, region transaction and checkpoint commit.
import BasicCompactionEngine, { type BasicCompactionConfig, type ResolvedConfig } from '@deepseek-ai/dsh-compaction-basic'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import type { CommandId } from '@deepseek-ai/dsh-commands/types'
import { SessionSeq, type EpochHeader, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { createProjectCompactionMeter } from './compaction-meter.ts'
import { assembleContextFor } from '@deepseek-ai/dsh-agent'
import { deriveEventMessage } from '@deepseek-ai/dsh-session'
import { projectRequestHooks, prepareProjectRequest, commitProjectAuxiliaryDispatch, bindCapturedProjectRequest } from './dispatch.ts'
import { prepareProjectHarness } from './harness.ts'
import { priceProjectRequestInput } from './meter.ts'
import { planAndCommitProjectRequest } from './pipeline.ts'
import { isProjectAuxiliaryDispatch, latestProjectDispatch, type ProjectRequestPayloadStore, type ProjectRequestPayload } from './records.ts'
import { emitProjectObservability, hasProjectObservabilitySink } from '../observability.ts'
import { computeScaledHeadroomTokens, createSafeToolResultPruner, type ActiveCompactionScope, type PruneObservation, type ToolResultPrunerLike } from './tail-safe-pruner.ts'
import { estimateContent } from './meter-estimate.ts'
import { withProjectCallIdentity } from '../model/capture.ts'
/**
 * Default one-shot summarization and durable checkpoint framing.
 *
 * @module @deepseek-ai/dsh-compaction-basic/summarizer
 */

import type { Context } from '@deepseek-ai/cordis'
import { CONTEXT_WINDOW_EXCEEDED_CODE, contentHasImage, BlockAssembler, LlmError } from '@deepseek-ai/dsh-llm'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import type {
  ContentBlock, FinishReason, GenerateOptions, LlmCallConfig, LlmResolvedModelInfo, Message, RequestMessage, TokenUsage, ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { PROJECT_COMPACTION_INSTRUCTION } from '../../prompts/catalog.generated.ts'

export { computeScaledHeadroomTokens } from './tail-safe-pruner.ts'

/** Internal short-circuit sentinel when a selected compaction span falls entirely outside the active request window. */
class EmptyCompactionSelectionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EmptyCompactionSelectionError'
  }
}

interface SummaryConfig {
  readonly summarizationProvider: string
  readonly summarizationModel: string
  readonly maxTokens: number
  readonly extraSuffix?: string
  readonly allowNewOmissions?: 'pressure'
  readonly preferLowReasoning?: boolean
  readonly retryMaxTokens?: number
}

/** Conservative default upper ceiling when bumping maxTokens after a MAX_TOKENS truncation. */
const DEFAULT_MAX_TOKENS_RETRY_CAP = 16_384
/** Concise-output directive appended only on a bounded MAX_TOKENS recovery retry. */
const MAX_TOKENS_RETRY_HINT = 'Previous summary attempt hit the output token cap. Keep every required section intact, but make every bullet maximally terse so the complete checkpoint finishes within the output limit.'

/** Tags wrapping the structured summary inside the landed checkpoint node. */
const SUMMARY_OPEN_TAG = '<compacted-summary>'

/**
 * The summarization directive, delivered as the FINAL user message after the
 * replayed conversation rather than as a distinct summarizer system prompt.
 * Keeping the conversation's own system prompt, tools, and message prefix in
 * front of it makes the auxiliary call a genuine prefix of the last routed
 * request, so the provider's KV cache is reused instead of invalidated.
 */
const COMPACTION_INSTRUCTION = PROJECT_COMPACTION_INSTRUCTION

/**
 * The replayed conversation surface the summarizer condenses. Reproducing the
 * last routed request's system prompt, tools, and leading messages verbatim
 * lets the auxiliary call reuse the provider's warm prefix cache; the trailing
 * compaction instruction is then the only novel input.
 */
export interface SummarizationInput {
  /** The conversation's tool schemas, reused for prefix-cache alignment; absent when the request carried none. */
  readonly tools?: readonly ToolSchema[]
  /** The derived system head, when present, followed by the shadowed region in surface order. */
  readonly messages: readonly Message[]
}

/** Safe summary content plus the exact auxiliary call envelope recorded with it. */
export type SummaryResult = {
  summary: ContentBlock[]
  provider: string
  model: string
  maxTokens?: number
  /** Provider-reported usage for this summarization request. */
  usage?: TokenUsage
} & (
  | {
    /** Complete provider output before the text-only summary projection. */
    rawOutput: ContentBlock[]
    /** Identifies exactly one call through this context's `ctx.llm.stream()`. */
    llmStreamCall: true
  }
  | {
    /** Optional complete output from an unmarked template, remote, or other summarizer. */
    rawOutput?: ContentBlock[]
    /** An unmarked result does not identify a call through this context's LLM seam. */
    llmStreamCall?: never
  }
)

function computeRetryMaxTokens(
  currentMaxTokens: number,
  model: Readonly<LlmResolvedModelInfo> | undefined,
  promptTokens: number,
  explicitCeiling: number | undefined,
): number {
  const targetBump = Math.max(
    currentMaxTokens * 2,
    Math.min(8_192, model?.defaultMaxTokens ?? 8_192),
  )
  let ceiling = explicitCeiling ?? DEFAULT_MAX_TOKENS_RETRY_CAP
  const contextWindow = model?.context?.contextWindow
  if (contextWindow !== undefined && Number.isInteger(contextWindow) && contextWindow > 0) {
    const room = Math.max(0, contextWindow - promptTokens - 256)
    const safeWindowCap = Math.min(Math.floor(contextWindow / 2), room)
    ceiling = Math.min(ceiling, Math.max(currentMaxTokens, safeWindowCap))
  }
  return Math.max(currentMaxTokens, Math.min(targetBump, ceiling))
}

interface SummarizationAttemptOutcome {
  readonly assembler: BlockAssembler
  readonly options: GenerateOptions
  readonly resolvedModel: Readonly<LlmResolvedModelInfo> | undefined
  readonly estimatedPromptTokens: number
}

async function runSummarizationAttempt(
  ctx: Context,
  target: { readonly provider: string; readonly model: string },
  input: SummarizationInput,
  agent: Agent,
  abort: AbortSignal,
  attemptParams: {
    readonly maxTokens: number
    readonly allowNewOmissions?: 'pressure'
    readonly lowerReasoning: boolean
    readonly suffixText: string
    readonly inheritedControls?: Pick<LlmCallConfig, 'reasoningEffort' | 'temperature' | 'stop'>
  },
): Promise<SummarizationAttemptOutcome> {
  let start: SessionEvent<'compaction/start'> | undefined
  let stepEvent: SessionEvent<'step/start'> | undefined
  const auxiliaryAfterStart: SessionEvent<'projects/auxiliary-dispatch-v2'>[] = []
  for (let index = Number(agent.session.seq) - 1; index >= 0; index--) {
    const event = agent.session.eventAt(SessionSeq(index))
    if (event === undefined) continue
    if (start === undefined) {
      if (isProjectAuxiliaryDispatch(event)) auxiliaryAfterStart.push(event)
      else if (event.type === 'compaction/start') start = event
    }
    if (stepEvent === undefined && event.type === 'step/start') stepEvent = event
    if (start !== undefined && stepEvent !== undefined) break
  }
  if (start === undefined) throw new Error('Projects compaction requires its actual native transaction')
  let priorAttempts = 0
  for (const event of auxiliaryAfterStart) if (event.data.compactionId === start.data.compactionId) priorAttempts++
  const attempt = priorAttempts + 1
  const hooks = projectRequestHooks(agent)
  const turn = start.data.turn ?? 0
  const step = stepEvent?.data.step ?? 0
  const prepareStartedAtMs = hasProjectObservabilitySink(agent.ctx) ? Date.now() : undefined
  const lease = await hooks?.beforePrepare?.({ agent, turn, step, attempt, signal: abort })
  const assembler = new BlockAssembler()
  let options!: GenerateOptions
  let resolvedModel: Readonly<LlmResolvedModelInfo> | undefined
  let estimatedPromptTokens = 0
  const selection = { provider: target.provider, model: target.model }
  try {
    const toolStep = ToolStep.capture(agent.ctx.tools, agent)
    const call = await ctx.llm.prepareCall(
      {
        ...(attemptParams.inheritedControls ?? {}),
        provider: target.provider,
        model: target.model,
        maxTokens: attemptParams.maxTokens,
      },
      abort,
      (controls, model) => {
        resolvedModel = model
        if (attemptParams.lowerReasoning && model.reasoning !== undefined && model.reasoning.efforts.length > 0) {
          return { ...controls, reasoningEffort: model.reasoning.efforts[0]!.id }
        }
        return controls
      },
    )
    const prepareInput = { agent, turn, step, attempt, signal: abort, purpose: 'compaction' as const, config: call.config, context: call.context }
    const prepared = hooks?.prepare ? await prepareProjectRequest(hooks, prepareInput) : await prepareProjectHarness(prepareInput)
    const assembly = await agent.ctx.systemPrompt.assemble({ ...assembleContextFor(agent, abort), modelSelection: selection, toolStep })
    const selectedIds = new Set(input.messages.map(message => message.id))
    const allowed = prepared.historySeqs === undefined ? undefined : new Set(prepared.historySeqs)
    const historySeqs = agent.session.surface.nodes.filter(seq => {
      const event = agent.session.eventAt(seq), message = event ? deriveEventMessage(event) : null
      return message !== null && selectedIds.has(message.id) && (allowed === undefined || allowed.has(seq))
    })
    if (allowed !== undefined && historySeqs.length === 0) {
      throw new EmptyCompactionSelectionError('Selected compaction range contains no messages in the active history window')
    }
    const { plan, context } = await planAndCommitProjectRequest({
      session: agent.session,
      owner: { purpose: 'compaction', compactionId: start.data.compactionId, attempt },
      header: { config: call.config, tools: assembly.tools, adapterDefaults: call.adapterDefaults },
      historySeqs,
      assembly,
      prepared,
      config: call.config,
      preparedCall: call,
      fallbackImagePricing: () => ctx.llm.imageRequestPricing(call.config.provider, call.config.model),
      signal: abort,
      suffix: [deepFreeze({ role: 'user' as const, content: [{ type: 'text' as const, text: attemptParams.suffixText }] })],
      ...(attemptParams.allowNewOmissions === undefined ? {} : { allowNewOmissions: attemptParams.allowNewOmissions }),
    })
    const candidate: GenerateOptions = {
      ...call.config,
      messages: plan.messages.map(item => item.message),
      ...plan.envelope.tools === undefined ? {} : { tools: plan.envelope.tools },
      ...plan.toolHistory === undefined ? {} : { toolHistory: plan.toolHistory },
      sessionId: agent.id,
      signal: abort,
      purpose: 'compaction',
    }
    let captured: ProjectRequestPayload | undefined
    const dispatch = commitProjectAuxiliaryDispatch(
      agent.session,
      candidate,
      { compactionId: start.data.compactionId, attempt },
      context,
      lease?.preset,
      agent.ctx.sessionPersistence as unknown as ProjectRequestPayloadStore,
      value => { captured = value },
      { ctx: agent.ctx, role: prepared.role, ...(prepareStartedAtMs === undefined ? {} : { prepareMs: Math.max(0, Date.now() - prepareStartedAtMs) }) },
    )
    if (!await agent.ctx.sessions.flush(agent.session)) throw new Error('Projects compaction has no durable Session writer')
    if (captured === undefined) throw new Error('PROJECT_REQUEST_CAPTURE_UNAVAILABLE')
    options = bindCapturedProjectRequest(captured.request, agent.session, abort)
    await withProjectCallIdentity(
      agent,
      { dispatchId: dispatch.data.dispatchId, attemptId: `${start.data.compactionId}:${attempt}`, role: prepared.role, turn, step, attempt },
      async () => {
        for await (const chunk of call.stream(options)) assembler.push(chunk)
      },
    )
    if (assembler.finish.kind === 'max-tokens') {
      const usage = assembler.usage
      const reportedInput = usage === undefined
        ? 0
        : usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
      estimatedPromptTokens = reportedInput > 0
        ? reportedInput
        : priceProjectRequestInput(
          { ctx: agent.ctx },
          { ...candidate, toolUpdate: context.toolUpdate },
          ctx.llm.imageRequestPricing(call.config.provider, call.config.model),
        ).inputTokens
    }
  } finally {
    try { await agent.ctx.sessions.flush(agent.session) } finally { await lease?.[Symbol.asyncDispose]() }
  }
  return { assembler, options, resolvedModel, estimatedPromptTokens }
}

interface SummaryRoute {
  readonly provider: string
  readonly model: string
}

/** Detach a route that names both provider and model; any other value is no route. */
function completeRoute(route: { provider?: string; model?: string } | undefined): SummaryRoute | undefined {
  if (route?.provider === undefined || route.provider.length === 0
    || route.model === undefined || route.model.length === 0) return undefined
  return { provider: route.provider, model: route.model }
}

/** Route recorded on the latest assistant/message event; undefined before the first answer. */
function latestAnsweredRoute(session: Session): SummaryRoute | undefined {
  for (let index = Number(session.seq) - 1; index >= 0; index--) {
    const event = session.eventAt(SessionSeq(index))
    if (event?.type === 'assistant/message') {
      return completeRoute(event.data.message.source)
    }
  }
  return undefined
}

/**
 * Resolve the route that summarizes the conversation and selects its policy
 * override. The route that last answered already accepted this history; the
 * latest header may name a route whose only request overflowed.
 */
function conversationTarget(agent: Agent): SummaryRoute | undefined {
  return latestAnsweredRoute(agent.session)
    ?? completeRoute(agent.session.requestHeader()?.config)
    ?? completeRoute(agent.options)
    ?? completeRoute(agent.model.current())
}

/**
 * Run the default cache-reusing `ctx.llm.stream()` summarization call: replay
 * the conversation prefix, then append the compaction instruction as the final
 * user message so the provider's warm prefix cache is reused.
 * @param ctx - context providing the LLM service.
 * @param config - resolved backend configuration.
 * @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
 * @param agent - supplies routed-model history, fallback model, and session id.
 * @param signal - optional cancellation forwarded to the adapter.
 * @param conversation - optional resolved conversation route (defaults to answered route, then latest header, then agent options/model).
 * @returns safe text-only summary blocks and the exact call envelope and output.
 */
export async function summarizeWithLlm(
  ctx: Context,
  config: SummaryConfig,
  input: SummarizationInput,
  agent: Agent,
  signal?: AbortSignal,
  conversation?: SummaryRoute,
): Promise<SummaryResult> {
  const latest = agent.session.requestHeader()?.config
  const configured = config.summarizationProvider.length === 0
    ? undefined
    : { provider: config.summarizationProvider, model: config.summarizationModel }
  const target = configured ?? conversation ?? conversationTarget(agent)
  if (target === undefined) {
    throw new Error(
      'no provider/model available for summarization: set both BasicCompactionConfig summarization fields, route one request, or set both AgentOptions fields',
    )
  }

  const abort = signal ?? new AbortController().signal
  const sameAsLatest = latest !== undefined
    && latest.provider === target.provider
    && latest.model === target.model
  const inheritedControls: Pick<LlmCallConfig, 'reasoningEffort' | 'temperature' | 'stop'> | undefined = sameAsLatest
    ? {
      ...(latest.reasoningEffort === undefined ? {} : { reasoningEffort: latest.reasoningEffort }),
      ...(latest.temperature === undefined ? {} : { temperature: latest.temperature }),
      ...(latest.stop === undefined ? {} : { stop: [...latest.stop] }),
    }
    : undefined
  let attemptMaxTokens = config.maxTokens
  let allowNewOmissions = config.allowNewOmissions
  // Preserve conversation reasoningEffort on attempt 1 for warm KV-cache reuse
  // unless preferLowReasoning is explicitly opted in (e.g. dedicated bots).
  let lowerReasoning = config.preferLowReasoning === true
  let extraRetryHint: string | undefined
  let retriedMaxTokens = false
  let retriedOverflow = false

  for (;;) {
    abort.throwIfAborted()
    const suffixText = [config.extraSuffix, extraRetryHint, COMPACTION_INSTRUCTION].filter(Boolean).join('\n\n')
    const outcome = await runSummarizationAttempt(ctx, target, input, agent, abort, {
      maxTokens: attemptMaxTokens,
      ...(allowNewOmissions === undefined ? {} : { allowNewOmissions }),
      lowerReasoning,
      suffixText,
      ...(inheritedControls === undefined ? {} : { inheritedControls }),
    })
    const { assembler, options, resolvedModel, estimatedPromptTokens } = outcome

    if (assembler.finish.kind === 'max-tokens' && !retriedMaxTokens && !abort.aborted) {
      retriedMaxTokens = true
      lowerReasoning = true
      extraRetryHint = MAX_TOKENS_RETRY_HINT
      attemptMaxTokens = computeRetryMaxTokens(
        attemptMaxTokens,
        resolvedModel,
        estimatedPromptTokens,
        config.retryMaxTokens,
      )
      continue
    }

    if (assembler.finish.kind === 'error'
      && assembler.finish.failure.code === CONTEXT_WINDOW_EXCEEDED_CODE
      && allowNewOmissions === undefined
      && !retriedOverflow
      && !abort.aborted) {
      retriedOverflow = true
      allowNewOmissions = 'pressure'
      continue
    }

    const error = finishError(assembler.finish)
    if (error !== undefined) throw error

    const rawOutput = assembler.blocks()
    const summary = summaryText(rawOutput)
    if (!summary.some(block => block.text.trim().length > 0)) {
      throw new Error('summarization produced no text summary content')
    }
    return {
      summary,
      rawOutput,
      llmStreamCall: true,
      provider: options.provider,
      model: options.model,
      maxTokens: attemptMaxTokens,
      ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
    }
  }
}

/** Map a terminal summarization finish to its fail-closed error. */
function finishError(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'error':
    case 'aborted': {
      return LlmError.fromFailure(finish.failure)
    }
    case 'max-tokens': {
      const error = new Error('summarization truncated at the token cap (incomplete checkpoint)') as Error & { code?: string }
      error.code = 'MAX_TOKENS'
      return error
    }
    default:
      return undefined
  }
}

function estimateSummaryBlocksTokens(blocks: readonly ContentBlock[]): number {
  return estimateContent(blocks)
}

function emitCompactionResult(
  agent: Agent,
  trigger: 'pressure' | 'context-overflow' | 'manual' | 'model-switch',
  outcome: 'completed' | 'pruned-only' | 'skipped-cooldown' | 'failed',
  details?: {
    readonly result?: CompactionResult
    readonly pruned?: PruneObservation
    readonly startedAtMs?: number
    readonly error?: unknown
  },
): void {
  if (!hasProjectObservabilitySink(agent.ctx)) return
  const now = Date.now()
  const projectId = latestProjectDispatch(agent.session)?.data.payload.owner.projectId
  const durationMs = details?.startedAtMs === undefined ? undefined : Math.max(0, now - details.startedAtMs)
  let preTokens: number | undefined
  let postTokens: number | undefined
  let compressionRatio: number | undefined
  let shadowedSeqCount: number | undefined
  let prunedCount: number | undefined
  let charsRemoved: number | undefined
  if (details?.result !== undefined) {
    preTokens = details.result.shadowedTokenCount
    postTokens = estimateSummaryBlocksTokens(details.result.summary)
    if (preTokens > 0) compressionRatio = postTokens / preTokens
    shadowedSeqCount = details.result.shadowedSeqs.length
  } else if (details?.pruned !== undefined) {
    preTokens = details.pruned.preTokens
    postTokens = details.pruned.postTokens
    if (preTokens > 0) compressionRatio = postTokens / preTokens
    prunedCount = details.pruned.prunedCount
    charsRemoved = details.pruned.charsRemoved
  }
  const errorText = details?.error === undefined
    ? undefined
    : details.error instanceof Error
      ? details.error.message
      : String(details.error)
  emitProjectObservability(agent.ctx, {
    kind: 'compaction.result',
    timestampMs: now,
    ts: now,
    sessionId: String(agent.session.id),
    ...(projectId === undefined ? {} : { projectId }),
    trigger,
    outcome,
    ...(preTokens === undefined ? {} : { preTokens }),
    ...(postTokens === undefined ? {} : { postTokens }),
    ...(compressionRatio === undefined ? {} : { compressionRatio }),
    ...(shadowedSeqCount === undefined ? {} : { shadowedSeqCount }),
    ...(prunedCount === undefined ? {} : { prunedCount }),
    ...(charsRemoved === undefined ? {} : { charsRemoved }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(errorText === undefined ? {} : { error: errorText }),
  })
}

/** Reject visual output and keep only text before synthesizing a user message. */
function summaryText(
  blocks: readonly ContentBlock[],
): Array<Extract<ContentBlock, { type: 'text' }>> {
  if (contentHasImage(blocks)) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
  }
  return blocks.filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
}

type BaseCompactPressure = (
  this: ProjectsCompactionEngine,
  agent: Agent,
  header: EpochHeader,
  signal: AbortSignal,
  requireBelowThreshold: boolean,
) => Promise<CompactionResult | null>

function wrapCompactionContext(
  baseCtx: Context,
  requestMeter: ReturnType<typeof createProjectCompactionMeter>,
  activeCompactions: WeakMap<Session, ActiveCompactionScope>,
): Context {
  const originalGet = baseCtx.get.bind(baseCtx)
  return baseCtx.extend({
    tokenMeter: requestMeter.meter,
    get: ((name: string, strict?: boolean) => {
      const value = originalGet(name as never, strict as never)
      if (name === 'toolResultPruner' && value !== undefined) {
        return createSafeToolResultPruner(value as ToolResultPrunerLike, requestMeter.meter, activeCompactions)
      }
      return value
    }) as Context['get'],
  })
}

function createBoundReceiver(
  rawEngine: ProjectsCompactionEngine,
  currentCtx: Context,
  engineCtx: Context,
  requestMeter: ReturnType<typeof createProjectCompactionMeter>,
  activeCompactions: WeakMap<Session, ActiveCompactionScope>,
  overrideConfig?: ResolvedConfig,
): ProjectsCompactionEngine {
  // Construct outside any service method so Cordis's createShadowMethod cannot
  // call getTraceable() on the return value and re-wrap `.ctx` back to raw useSite.
  const targetCtx = currentCtx === engineCtx
    ? engineCtx
    : wrapCompactionContext(currentCtx, requestMeter, activeCompactions)
  const needsCtx = targetCtx !== engineCtx
  const needsConfig = overrideConfig !== undefined && overrideConfig !== rawEngine.config
  if (!needsCtx && !needsConfig) return rawEngine
  const descriptors: PropertyDescriptorMap = {}
  if (needsCtx) {
    descriptors.ctx = { value: targetCtx, enumerable: true, configurable: true }
  }
  if (needsConfig) {
    descriptors.config = { value: overrideConfig, enumerable: true, configurable: true }
  }
  return Object.create(rawEngine, descriptors) as ProjectsCompactionEngine
}

/** Only request preparation is Projects-owned; the native region algorithm remains in use. */
export class ProjectsCompactionEngine extends BasicCompactionEngine {
  // Projects owns replacement of the complete immutable policy. The inherited
  // native engine and its retry state remain mounted; no frozen object mutates.
  declare config: ResolvedConfig
  private readonly engineCtx: Context
  private readonly requestMeter: ReturnType<typeof createProjectCompactionMeter>
  private readonly pressureCooldown = new WeakMap<Session, { remainingSteps: number; consecutiveFailures: number }>()
  private readonly activeCompactions = new WeakMap<Session, ActiveCompactionScope>()
  private readonly lastPruneBySession = new WeakMap<Session, PruneObservation>()
  private readonly explicitMaxTokens: boolean
  private readonly policyState: {
    readonly rawEngine: ProjectsCompactionEngine
    operationDepth: number
    pendingBudget?: { maxTokens: number; headroomTokens: number }
    pendingSummaryPolicy?: { preferLowReasoning?: boolean; retryMaxTokens?: number }
    requestBudget?: (agent: Agent, signal: AbortSignal) => Promise<{ maxTokens: number; headroomTokens: number } | undefined>
    compactionSuffix?: () => string
    summaryPolicy: { preferLowReasoning: boolean; retryMaxTokens?: number }
  }
  constructor(ctx: Context, config: BasicCompactionConfig = {}) {
    const requestMeter = createProjectCompactionMeter(ctx)
    const activeCompactions = new WeakMap<Session, ActiveCompactionScope>()
    const engineCtx = wrapCompactionContext(ctx, requestMeter, activeCompactions)
    super(engineCtx, config)
    this.engineCtx = engineCtx
    this.requestMeter = requestMeter
    this.activeCompactions = activeCompactions
    this.explicitMaxTokens = config.maxTokens !== undefined
    this.policyState = {
      rawEngine: this,
      operationDepth: 0,
      summaryPolicy: { preferLowReasoning: false },
    }
    const baseCompactPressure = (
      BasicCompactionEngine.prototype as unknown as { compactPressure: BaseCompactPressure }
    ).compactPressure
    Object.defineProperty(this, 'compactPressure', {
      configurable: true,
      writable: true,
      value: (
        agent: Agent,
        header: EpochHeader,
        signal: AbortSignal,
        requireBelowThreshold: boolean,
      ) => this.runCompactPressure(baseCompactPressure, agent, header, signal, requireBelowThreshold),
    })
  }

  private async withActiveScope<T>(
    session: Session,
    scope: ActiveCompactionScope,
    action: () => Promise<T>,
  ): Promise<T> {
    const previous = this.activeCompactions.get(session)
    this.activeCompactions.set(session, scope)
    try {
      return await action()
    } finally {
      if (scope.pruneObservation !== undefined) {
        const recorded = this.lastPruneBySession.get(session)
        this.lastPruneBySession.set(session, recorded === undefined
          ? scope.pruneObservation
          : {
            prunedCount: recorded.prunedCount + scope.pruneObservation.prunedCount,
            charsRemoved: recorded.charsRemoved + scope.pruneObservation.charsRemoved,
            preTokens: recorded.preTokens,
            postTokens: scope.pruneObservation.postTokens,
          })
      }
      if (this.activeCompactions.get(session) === scope) {
        if (previous === undefined) this.activeCompactions.delete(session)
        else this.activeCompactions.set(session, previous)
      }
    }
  }

  private async resolvePressurePlan(
    header: EpochHeader,
    signal: AbortSignal,
  ): Promise<{
    readonly effectiveConfig: ResolvedConfig
    readonly retainTokens?: number
    readonly thresholdTokens?: number
    readonly scaledMaxTokens?: number
  }> {
    const target = header.config
    const override = this.config.modelPolicies.find(
      policy => policy.provider === target.provider && policy.model === target.model,
    )
    const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
    signal.throwIfAborted()
    const contextWindow = info.context?.contextWindow
    if (contextWindow === undefined || !Number.isInteger(contextWindow) || contextWindow <= 0) {
      return { effectiveConfig: this.config }
    }
    const reserved = target.maxTokens ?? info.defaultMaxTokens ?? 0
    const messageBudget = contextWindow - reserved
    if (!Number.isInteger(reserved) || reserved < 0 || messageBudget <= 0) {
      return { effectiveConfig: this.config }
    }
    const thresholdRatio = override?.thresholdRatio ?? this.config.thresholdRatio
    const usesBotBudget = this.policyState.requestBudget !== undefined
    const hasExplicitModelHeadroom = override?.headroomTokens !== undefined
    const configuredHeadroom = override?.headroomTokens ?? this.config.headroomTokens
    const effectiveHeadroom = usesBotBudget || hasExplicitModelHeadroom
      ? configuredHeadroom
      : computeScaledHeadroomTokens(configuredHeadroom, contextWindow, reserved, thresholdRatio)

    const effectiveConfig = !usesBotBudget && !hasExplicitModelHeadroom && effectiveHeadroom !== this.config.headroomTokens
      ? deepFreeze({ ...this.config, headroomTokens: effectiveHeadroom })
      : this.config

    const pressureBudget = messageBudget - effectiveHeadroom
    const thresholdTokens = pressureBudget > 0
      ? Math.floor(Math.min(contextWindow * thresholdRatio, pressureBudget))
      : undefined
    const retainTokens = override?.retainTokens !== undefined
      ? override.retainTokens
      : override?.retainRatio !== undefined
        ? Math.floor(messageBudget * override.retainRatio)
        : this.config.retainTokens !== undefined
          ? this.config.retainTokens
          : Math.floor(messageBudget * this.config.retainRatio)
    let scaledMaxTokens = !usesBotBudget && !this.explicitMaxTokens && override?.maxTokens === undefined
      && effectiveHeadroom !== this.config.headroomTokens
      ? Math.max(1, Math.min(this.config.maxTokens, effectiveHeadroom))
      : undefined
    const summarizationProvider = override?.summarizationProvider ?? this.config.summarizationProvider
    const summarizationModel = override?.summarizationModel ?? this.config.summarizationModel
    if (!usesBotBudget && !this.explicitMaxTokens && override?.maxTokens === undefined
      && summarizationProvider.length > 0 && summarizationModel.length > 0
      && (summarizationProvider !== target.provider || summarizationModel !== target.model)) {
      try {
        const summaryInfo = await this.ctx.llm.resolveModelInfo(summarizationProvider, summarizationModel, signal)
        signal.throwIfAborted()
        const summaryWindow = summaryInfo.context?.contextWindow
        const summaryReserved = summaryInfo.defaultMaxTokens ?? 0
        if (summaryWindow !== undefined && Number.isInteger(summaryWindow) && summaryWindow > 0
          && Number.isInteger(summaryReserved) && summaryReserved >= 0 && summaryWindow > summaryReserved) {
          const summaryCap = computeScaledHeadroomTokens(
            this.config.maxTokens,
            summaryWindow,
            summaryReserved,
            thresholdRatio,
          )
          if (summaryCap < this.config.maxTokens) {
            scaledMaxTokens = Math.max(1, Math.min(scaledMaxTokens ?? this.config.maxTokens, summaryCap))
          }
        }
      } catch (error) {
        signal.throwIfAborted()
        void error
      }
    }

    return { effectiveConfig, retainTokens, thresholdTokens, scaledMaxTokens }
  }

  private async runCompactPressure(
    baseCompactPressure: BaseCompactPressure,
    agent: Agent,
    header: EpochHeader,
    signal: AbortSignal,
    requireBelowThreshold: boolean,
  ): Promise<CompactionResult | null> {
    const raw = this.policyState.rawEngine
    const isOuter = raw.policyState.operationDepth === 0
    const trigger = isOuter && requireBelowThreshold ? 'model-switch' as const : 'pressure' as const
    const startedAtMs = isOuter && hasProjectObservabilitySink(agent.ctx) ? Date.now() : undefined
    if (isOuter) raw.lastPruneBySession.delete(agent.session)
    return raw.withNativePolicy(async () => {
      try {
        await raw.requestMeter.prepare(agent, signal)
        const plan = await raw.resolvePressurePlan(header, signal)
        const scope: ActiveCompactionScope = {
          trigger,
          header,
          ...(plan.retainTokens === undefined ? {} : { retainTokens: plan.retainTokens }),
          ...(plan.thresholdTokens === undefined ? {} : { thresholdTokens: plan.thresholdTokens }),
          ...(plan.scaledMaxTokens === undefined ? {} : { scaledMaxTokens: plan.scaledMaxTokens }),
        }
        const receiver = createBoundReceiver(
          raw,
          this.ctx,
          raw.engineCtx,
          raw.requestMeter,
          raw.activeCompactions,
          plan.effectiveConfig,
        )
        const result = await raw.withActiveScope(agent.session, scope, () => (
          baseCompactPressure.call(receiver, agent, header, signal, requireBelowThreshold)
        ))
        if (result !== null) {
          raw.pressureCooldown.delete(agent.session)
          if (isOuter) emitCompactionResult(agent, trigger, 'completed', { result, startedAtMs })
        } else if (isOuter) {
          const pruned = raw.lastPruneBySession.get(agent.session)
          if (pruned !== undefined && pruned.prunedCount > 0) {
            emitCompactionResult(agent, trigger, 'pruned-only', { pruned, startedAtMs })
          }
        }
        return result
      } catch (error) {
        if (error instanceof EmptyCompactionSelectionError && !requireBelowThreshold) {
          return null
        }
        if (isOuter) emitCompactionResult(agent, trigger, 'failed', { startedAtMs, error })
        throw error
      } finally {
        if (isOuter) raw.lastPruneBySession.delete(agent.session)
      }
    })
  }

  override async compactIfNeeded(agent: Agent, trigger: CompactionTrigger, signal: AbortSignal) {
    const raw = this.policyState.rawEngine
    if (trigger === 'pressure') {
      const cooldown = raw.pressureCooldown.get(agent.session)
      if (cooldown !== undefined && cooldown.remainingSteps > 0) {
        cooldown.remainingSteps--
        emitCompactionResult(agent, 'pressure', 'skipped-cooldown')
        return null
      }
    }
    const isOuter = raw.policyState.operationDepth === 0
    const startedAtMs = isOuter && hasProjectObservabilitySink(agent.ctx) ? Date.now() : undefined
    if (raw.policyState.requestBudget !== undefined) {
      const budget = await raw.policyState.requestBudget(agent, signal)
      signal.throwIfAborted()
      if (budget === undefined) return null
      raw.updateRequestBudget(budget)
    }
    return raw.withNativePolicy(async () => {
      await raw.requestMeter.prepare(agent, signal)
      const superCompactIfNeeded = (
        Object.getPrototypeOf(ProjectsCompactionEngine.prototype) as {
          compactIfNeeded: typeof BasicCompactionEngine.prototype.compactIfNeeded
        }
      ).compactIfNeeded
      const invokeSuper = async (): Promise<CompactionResult | null> => {
        const receiver = createBoundReceiver(
          raw,
          this.ctx,
          raw.engineCtx,
          raw.requestMeter,
          raw.activeCompactions,
        )
        if (trigger !== 'context-overflow') {
          return superCompactIfNeeded.call(receiver, agent, trigger, signal)
        }
        const header = agent.session.requestHeader()
        let plan: Awaited<ReturnType<ProjectsCompactionEngine['resolvePressurePlan']>> | undefined
        if (header !== undefined && header.config.provider.length > 0 && header.config.model.length > 0) {
          try {
            plan = await raw.resolvePressurePlan(header, signal)
          } catch (error) {
            signal.throwIfAborted()
            void error
          }
        }
        const scope: ActiveCompactionScope = {
          trigger: 'context-overflow',
          ...(header === undefined ? {} : { header }),
          ...(plan?.retainTokens === undefined ? {} : { retainTokens: plan.retainTokens }),
          ...(plan?.thresholdTokens === undefined ? {} : { thresholdTokens: plan.thresholdTokens }),
          ...(plan?.scaledMaxTokens === undefined ? {} : { scaledMaxTokens: plan.scaledMaxTokens }),
        }
        return raw.withActiveScope(agent.session, scope, () => (
          superCompactIfNeeded.call(receiver, agent, trigger, signal)
        ))
      }
      if (isOuter) raw.lastPruneBySession.delete(agent.session)
      try {
        const result = await invokeSuper()
        if (result !== null) {
          raw.pressureCooldown.delete(agent.session)
          if (isOuter) emitCompactionResult(agent, trigger, 'completed', { result, startedAtMs })
        } else if (isOuter) {
          const pruned = raw.lastPruneBySession.get(agent.session)
          if (pruned !== undefined && pruned.prunedCount > 0) {
            emitCompactionResult(agent, trigger, 'pruned-only', { pruned, startedAtMs })
          }
        }
        return result
      } catch (error) {
        if (error instanceof EmptyCompactionSelectionError) {
          return null
        }
        if (trigger === 'pressure' && !signal.aborted) {
          const previous = raw.pressureCooldown.get(agent.session)
          const consecutiveFailures = (previous?.consecutiveFailures ?? 0) + 1
          const remainingSteps = Math.min(8, 2 ** Math.min(consecutiveFailures, 3))
          raw.pressureCooldown.set(agent.session, { remainingSteps, consecutiveFailures })
        }
        if (isOuter) emitCompactionResult(agent, trigger, 'failed', { startedAtMs, error })
        throw error
      } finally {
        if (isOuter) raw.lastPruneBySession.delete(agent.session)
      }
    })
  }
  /** Bot-only capacity refresh, before native policy selection and pressure. */
  setRequestBudgetResolver(resolve: NonNullable<ProjectsCompactionEngine['policyState']['requestBudget']>): void {
    this.policyState.requestBudget = resolve
  }
  /** Bot-only auxiliary compaction directive appended to the final user suffix instead of mutating system prompt. */
  setCompactionSuffix(suffix: () => string): void {
    this.policyState.compactionSuffix = suffix
  }
  /** Optional summary resilience policy (e.g. bot low-reasoning preference and safe MAX_TOKENS retry ceiling). */
  setSummaryPolicy(policy: { preferLowReasoning?: boolean; retryMaxTokens?: number }): void {
    if (policy.retryMaxTokens !== undefined
      && (!Number.isSafeInteger(policy.retryMaxTokens) || policy.retryMaxTokens < 1)) {
      throw new Error('Invalid Project compaction summary retryMaxTokens')
    }
    if (this.policyState.operationDepth > 0) {
      this.policyState.pendingSummaryPolicy = {
        ...this.policyState.pendingSummaryPolicy,
        ...(policy.preferLowReasoning === undefined ? {} : { preferLowReasoning: policy.preferLowReasoning }),
        ...(policy.retryMaxTokens === undefined ? {} : { retryMaxTokens: policy.retryMaxTokens }),
      }
      return
    }
    if (policy.preferLowReasoning !== undefined) {
      this.policyState.summaryPolicy.preferLowReasoning = policy.preferLowReasoning
    }
    if (policy.retryMaxTokens !== undefined) {
      this.policyState.summaryPolicy.retryMaxTokens = policy.retryMaxTokens
    }
  }
  /** Replace only the bot's summary cap and headroom, retaining native policy. */
  updateRequestBudget(budget: { maxTokens: number; headroomTokens: number }): void {
    if (!Number.isSafeInteger(budget.maxTokens) || budget.maxTokens < 1
      || !Number.isSafeInteger(budget.headroomTokens) || budget.headroomTokens < 0) throw new Error('Invalid Project compaction request budget')
    if (this.policyState.operationDepth > 0) {
      this.policyState.pendingBudget = { maxTokens: budget.maxTokens, headroomTokens: budget.headroomTokens }
      return
    }
    this.config = deepFreeze({ ...this.config, ...budget })
  }
  /** One native operation may call nested regions and run multiple summaries. */
  private async withNativePolicy<T>(action: () => Promise<T>): Promise<T> {
    this.policyState.operationDepth++
    try { return await action() }
    finally {
      this.policyState.operationDepth--
      if (this.policyState.operationDepth === 0) {
        if (this.policyState.pendingBudget !== undefined) {
          const pending = this.policyState.pendingBudget
          this.policyState.pendingBudget = undefined
          this.updateRequestBudget(pending)
        }
        if (this.policyState.pendingSummaryPolicy !== undefined) {
          const pendingPolicy = this.policyState.pendingSummaryPolicy
          this.policyState.pendingSummaryPolicy = undefined
          this.setSummaryPolicy(pendingPolicy)
        }
      }
    }
  }
  override async compactRegion(start: SessionSeq, end: SessionSeq, agent: Agent, signal?: AbortSignal) {
    const raw = this.policyState.rawEngine
    const isOuter = raw.policyState.operationDepth === 0
    const startedAtMs = isOuter && hasProjectObservabilitySink(agent.ctx) ? Date.now() : undefined
    return raw.withNativePolicy(async () => {
      await raw.requestMeter.prepare(agent, signal)
      const activeScope = raw.activeCompactions.get(agent.session)
      if (activeScope?.trigger === 'pressure') {
        const measuredNodes = raw.requestMeter.meter.measure(agent.session, activeScope.header).nodes
        const startIdx = measuredNodes.findIndex(node => node.seq === start)
        const endIdx = measuredNodes.findIndex(node => node.seq === end)
        if (startIdx !== -1 && endIdx !== -1 && startIdx <= endIdx) {
          let selectedTokens = 0
          for (let index = startIdx; index <= endIdx; index++) selectedTokens += measuredNodes[index]!.tokens
          if (selectedTokens === 0) {
            throw new EmptyCompactionSelectionError('Selected pressure compaction range has zero priced tokens in the active request')
          }
        }
      }
      const receiver = createBoundReceiver(
        raw,
        this.ctx,
        raw.engineCtx,
        raw.requestMeter,
        raw.activeCompactions,
      )
      try {
        const result = await BasicCompactionEngine.prototype.compactRegion.call(receiver, start, end, agent, signal)
        if (result !== null) {
          raw.pressureCooldown.delete(agent.session)
          if (isOuter) emitCompactionResult(agent, 'manual', 'completed', { result, startedAtMs })
        }
        return result
      } catch (error) {
        if (isOuter) emitCompactionResult(agent, 'manual', 'failed', { startedAtMs, error })
        throw error
      }
    })
  }
  override async compactNow(agent: Agent, signal: AbortSignal, sourceCommandId?: CommandId) {
    const raw = this.policyState.rawEngine
    const isOuter = raw.policyState.operationDepth === 0
    const startedAtMs = isOuter && hasProjectObservabilitySink(agent.ctx) ? Date.now() : undefined
    return raw.withNativePolicy(async () => {
      await raw.requestMeter.prepare(agent, signal)
      const receiver = createBoundReceiver(
        raw,
        this.ctx,
        raw.engineCtx,
        raw.requestMeter,
        raw.activeCompactions,
      )
      const header = agent.session.requestHeader()
      const currentModel = agent.model.current()
      const fallbackConfig = currentModel !== undefined
        ? { provider: currentModel.provider, model: currentModel.model }
        : (agent.options.provider && agent.options.model
          ? { provider: agent.options.provider, model: agent.options.model }
          : undefined)
      const effectiveHeader = header ?? (fallbackConfig === undefined ? undefined : { config: fallbackConfig } as EpochHeader)
      let plan: Awaited<ReturnType<ProjectsCompactionEngine['resolvePressurePlan']>> | undefined
      if (effectiveHeader !== undefined && effectiveHeader.config.provider.length > 0 && effectiveHeader.config.model.length > 0) {
        try {
          plan = await raw.resolvePressurePlan(effectiveHeader, signal)
        } catch (error) {
          signal.throwIfAborted()
          void error
        }
      }
      const scope: ActiveCompactionScope = {
        trigger: 'manual',
        ...(header === undefined ? {} : { header }),
        ...(plan?.retainTokens === undefined ? {} : { retainTokens: plan.retainTokens }),
        ...(plan?.thresholdTokens === undefined ? {} : { thresholdTokens: plan.thresholdTokens }),
        ...(plan?.scaledMaxTokens === undefined ? {} : { scaledMaxTokens: plan.scaledMaxTokens }),
      }
      try {
        const result = await raw.withActiveScope(agent.session, scope, () => (
          BasicCompactionEngine.prototype.compactNow.call(receiver, agent, signal, sourceCommandId)
        ))
        if (result !== null) {
          raw.pressureCooldown.delete(agent.session)
          if (isOuter) emitCompactionResult(agent, 'manual', 'completed', { result, startedAtMs })
        }
        return result
      } catch (error) {
        if (isOuter) emitCompactionResult(agent, 'manual', 'failed', { startedAtMs, error })
        throw error
      }
    })
  }
  protected override summarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal): Promise<SummaryResult> {
    const route = conversationTarget(agent)
    const override = route === undefined
      ? undefined
      : this.config.modelPolicies.find(policy => policy.provider === route.provider && policy.model === route.model)
    const extraSuffix = this.policyState.compactionSuffix?.()
    const scope = this.activeCompactions.get(agent.session)
    const configuredMaxTokens = override?.maxTokens ?? this.config.maxTokens
    const effectiveMaxTokens = scope?.scaledMaxTokens !== undefined
      ? Math.min(configuredMaxTokens, scope.scaledMaxTokens)
      : configuredMaxTokens
    const allowNewOmissions = scope?.trigger === 'context-overflow' ? 'pressure' as const : undefined
    return summarizeWithLlm(this.ctx, {
      summarizationProvider: override?.summarizationProvider ?? this.config.summarizationProvider,
      summarizationModel: override?.summarizationModel ?? this.config.summarizationModel,
      maxTokens: effectiveMaxTokens,
      ...(extraSuffix === undefined ? {} : { extraSuffix }),
      ...(allowNewOmissions === undefined ? {} : { allowNewOmissions }),
      ...(this.policyState.summaryPolicy.preferLowReasoning ? { preferLowReasoning: true } : {}),
      ...(this.policyState.summaryPolicy.retryMaxTokens === undefined ? {} : { retryMaxTokens: this.policyState.summaryPolicy.retryMaxTokens }),
    }, input, agent, signal, route)
  }
}
export default ProjectsCompactionEngine
