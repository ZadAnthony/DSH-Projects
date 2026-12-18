/** One native compactor per dedicated bot, with request-owned capacity budgets. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { LlmCallConfig, LlmModelContext } from '@deepseek-ai/dsh-llm'
import { ProjectsCompactionEngine } from './compaction.ts'
import { onProjectRequestPrepare } from './harness.ts'

export function installBotCompaction(ctx: Context, agent: Agent, options: {
  name: 'Memory' | 'Manager'
  checkpoint: () => string
}): void {
  let engine: ProjectsCompactionEngine | undefined
  let installing: Promise<ProjectsCompactionEngine> | undefined
  let warned = false
  const warn = (message: string) => {
    if (!warned) ctx.logger.warn(`${options.name} compaction ${message}; retaining the original request/error`)
    warned = true
  }
  const budgetFor = (route: LlmCallConfig, context: LlmModelContext | undefined) => {
    const available = context === undefined ? undefined : context.contextWindow - (route.maxTokens ?? 0)
    if (available === undefined || available < 16) {
      warn('has no declared usable model context budget')
      return undefined
    }
    // Keep the existing bot budget ratio for initial headroom/summary cap.
    // On MAX_TOKENS truncation, allow one bounded recovery retry up to 1/4 of
    // usable context (capped at 16K) alongside lowest selectable reasoning effort.
    const tokens = Math.min(4096, route.maxTokens ?? 4096, Math.floor(available / 16))
    const retryMaxTokens = Math.min(16_384, Math.max(tokens, Math.floor(available / 4)))
    return { maxTokens: tokens, headroomTokens: tokens, retryMaxTokens }
  }
  const refresh = async (current: Agent, signal: AbortSignal) => {
    const route = current.session.requestHeader()?.config
    if (route === undefined) return undefined
    try {
      const model = await ctx.llm.resolveModelInfo(route.provider, route.model, signal)
      signal.throwIfAborted()
      // Pressure prices the last actual routed request, including its actual
      // output reservation. The next prepare supplies its newly resolved cap.
      const resolved = budgetFor({ ...route, maxTokens: route.maxTokens ?? model.defaultMaxTokens }, model.context)
      if (resolved === undefined) return undefined
      engine?.setSummaryPolicy({ preferLowReasoning: true, retryMaxTokens: resolved.retryMaxTokens })
      return { maxTokens: resolved.maxTokens, headroomTokens: resolved.headroomTokens }
    } catch (error) {
      signal.throwIfAborted()
      warn(`model metadata unavailable: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }
  const compactionDirective = () => [
    'Native compaction auxiliary request. Produce only the Markdown checkpoint required by the final compaction instruction; do not call tools or perform normal bot decisions, writes or settlement in this auxiliary request.',
    options.checkpoint(),
  ].filter(Boolean).join('\n\n')
  ctx.effect(() => onProjectRequestPrepare(agent, async (payload, previous) => {
    // Keep the conversation system prompt intact for prefix KV cache reuse;
    // the bot compaction directive is appended to the final user suffix instead.
    if (payload.purpose === 'compaction') return previous
    // Cold/close-only carriers have no prepared route and resolve nothing.
    if (payload.config === undefined) return previous
    const budget = budgetFor(payload.config, payload.context)
    if (budget === undefined) return previous
    if (engine === undefined) {
      const pending = installing ??= (async () => {
        const fiber = ctx.isolate('compaction').plugin(ProjectsCompactionEngine, {
          maxTokens: budget.maxTokens,
          headroomTokens: budget.headroomTokens,
        })
        try {
          await fiber.await()
          const installed = fiber.ctx.compaction
          if (!(installed instanceof ProjectsCompactionEngine)) throw new Error('Project bot compaction engine is unavailable')
          installed.setRequestBudgetResolver(refresh)
          installed.setCompactionSuffix(compactionDirective)
          installed.setSummaryPolicy({ preferLowReasoning: true, retryMaxTokens: budget.retryMaxTokens })
          return installed
        } catch (error) {
          void fiber.dispose()
          throw error
        }
      })()
      try {
        engine = await pending
      } catch (error) {
        if (installing === pending) installing = undefined
        throw error
      }
    }
    payload.signal.throwIfAborted()
    engine.setSummaryPolicy({ preferLowReasoning: true, retryMaxTokens: budget.retryMaxTokens })
    engine.updateRequestBudget({ maxTokens: budget.maxTokens, headroomTokens: budget.headroomTokens })
    return previous
  }))
}
