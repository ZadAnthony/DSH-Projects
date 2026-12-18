import type { LlmCallConfig, LlmImageRequestPricing, PreparedLlmCall, RequestMessage, SystemMessage } from '@deepseek-ai/dsh-llm'
import { createSystemMessage } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage, type Session, type SessionSeq } from '@deepseek-ai/dsh-session'
import type { PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import { renderContextSections, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import type { ProjectRequestPreparation } from './dispatch.ts'
import { commitRequestPlan, planRequestDispatch } from './projection.ts'
import { prepareRuntimeCurrentBlocks, withRuntimeRequestProjection } from './runtime-current.ts'
import type { RequestDispatchData, RequestDispatchPlan, RequestDispatchPlanInput } from './types.ts'
import { preparedProjectConfigurationGeneration, preparedProjectImagePricing } from '../model/capture.ts'

export interface PlanProjectRequestInput {
  readonly session: Session
  readonly owner: RequestDispatchPlanInput['owner']
  readonly header: RequestDispatchPlanInput['header']
  readonly headerSeq?: SessionSeq
  readonly historySeqs?: readonly SessionSeq[]
  readonly assembly: PromptAssembly
  readonly prepared: ProjectRequestPreparation
  readonly config: LlmCallConfig
  readonly preparedCall?: PreparedLlmCall
  readonly fallbackImagePricing: () => LlmImageRequestPricing | undefined
  readonly signal: AbortSignal
  readonly suffix?: readonly RequestMessage[]
  readonly allowNewOmissions?: 'front-change' | 'pressure'
  readonly startsSeries?: boolean
}

export interface CommittedProjectRequestPlan {
  readonly renderedPrompt: string
  readonly plan: RequestDispatchPlan
  readonly context: RequestDispatchData
}

/** Single request-planning pipeline shared by conversation steps and compaction auxiliary calls. */
export async function planAndCommitProjectRequest(
  input: PlanProjectRequestInput,
): Promise<CommittedProjectRequestPlan> {
  const renderedPrompt = renderProjectSystemPrompt(input.assembly, input.prepared.currentRequirements)
  const sections = renderContextSections(input.assembly)
  const systemPlan = resolveSystemPromptPlanning(input.session, renderedPrompt, {
    inHistory: input.preparedCall?.systemPromptUpdate === 'in-history',
    ...(input.historySeqs === undefined ? {} : { historySeqs: input.historySeqs }),
    allowTailUpdate: input.owner.purpose === 'compaction',
  })
  const planning: RequestDispatchPlanInput = {
    owner: input.owner,
    header: input.header,
    ...(input.headerSeq === undefined ? {} : { headerSeq: input.headerSeq }),
    ...(input.historySeqs === undefined ? {} : { historySeqs: input.historySeqs }),
    sourcedHistory: input.prepared.sourcedHistory,
    ...(systemPlan.system === undefined ? {} : { system: systemPlan.system }),
    ...(systemPlan.systemUpdate === undefined ? {} : { systemUpdate: systemPlan.systemUpdate }),
    currentBlocks: [
      ...(input.prepared.currentBlocks ?? []),
      ...prepareRuntimeCurrentBlocks(input.session, sections),
    ],
    historyProjection: withRuntimeRequestProjection(input.prepared.historyProjection, sections),
    inputPolicy: input.prepared.inputPolicy,
    toolUpdate: input.preparedCall?.toolUpdate,
    ...(input.suffix === undefined ? {} : { suffix: input.suffix }),
    ...(input.allowNewOmissions === undefined ? {} : { allowNewOmissions: input.allowNewOmissions }),
    ...(input.startsSeries === true ? { startsSeries: true } : {}),
  }

  let plan = planRequestDispatch(input.session, planning)
  if (input.prepared.projectCandidate !== undefined) {
    const imageRequestPricing = input.preparedCall !== undefined
      && preparedProjectConfigurationGeneration(input.preparedCall) !== undefined
      ? preparedProjectImagePricing(input.preparedCall)
      : input.fallbackImagePricing()
    const projection = await input.prepared.projectCandidate({
      candidate: plan,
      signal: input.signal,
      contextWindow: input.preparedCall?.context?.contextWindow,
      reservedOutputTokens: input.config.maxTokens ?? 0,
      imageRequestPricing,
    })
    if (projection.length > 0 || input.session.seq !== plan.baseRevision) {
      plan = planRequestDispatch(input.session, { ...planning, contentProjection: projection })
    }
  }

  const context = commitRequestPlan(input.session, plan)
  return { renderedPrompt, plan, context }
}

/** Combine assembled system prompt with optional role current requirements. */
export function renderProjectSystemPrompt(assembly: PromptAssembly, currentRequirements?: string): string {
  return [renderPrompt(assembly), currentRequirements].filter(Boolean).join('\n\n')
}

function systemMessageText(message: RequestMessage): string | undefined {
  if (message.role !== 'system' || message.content.length === 0) return undefined
  const texts = message.content.filter(block => block.type === 'text')
  return texts.length === message.content.length ? texts.map(block => block.text).join('') : undefined
}

/**
 * Preserve committed in-history `system/message` events when the route supports
 * `systemPromptUpdate: 'in-history'` and the selected surface already holds a
 * leading system prompt head. Fall back to rewriting `messages[0]` for non-`in-history`
 * routes or surfaces without a leading committed system prompt.
 */
export function resolveSystemPromptPlanning(
  session: Session,
  renderedPrompt: string,
  options: { readonly inHistory: boolean; readonly historySeqs?: readonly SessionSeq[]; readonly allowTailUpdate?: boolean },
): { readonly system?: SystemMessage; readonly systemUpdate?: SystemMessage } {
  if (!options.inHistory) return { system: createSystemMessage(renderedPrompt) }
  const selected = options.historySeqs === undefined ? undefined : new Set(options.historySeqs)
  const systemMessages: { readonly index: number; readonly text: string }[] = []
  let messageIndex = 0
  for (const seq of session.surface.nodes) {
    if (selected !== undefined && !selected.has(seq)) continue
    const event = session.eventAt(seq)
    const message = event ? deriveEventMessage(event) : null
    if (message === null) continue
    if (message.role === 'system') {
      const text = systemMessageText(message)
      if (text !== undefined) systemMessages.push({ index: messageIndex, text })
    }
    messageIndex++
  }
  const head = systemMessages[0]
  const latest = systemMessages.at(-1)
  if (head === undefined || latest === undefined || head.index !== 0) {
    return { system: createSystemMessage(renderedPrompt) }
  }
  if (latest.text === renderedPrompt) return {}
  if (options.allowTailUpdate === true && renderedPrompt.length > 0) {
    return { systemUpdate: createSystemMessage(renderedPrompt) }
  }
  return { system: createSystemMessage(renderedPrompt) }
}
