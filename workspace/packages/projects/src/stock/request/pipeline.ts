import type { LlmCallConfig, LlmImageRequestPricing, PreparedLlmCall, RequestMessage } from '@deepseek-ai/dsh-llm'
import { createSystemMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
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
  const planning = {
    owner: input.owner,
    header: input.header,
    ...(input.headerSeq === undefined ? {} : { headerSeq: input.headerSeq }),
    ...(input.historySeqs === undefined ? {} : { historySeqs: input.historySeqs }),
    sourcedHistory: input.prepared.sourcedHistory,
    system: createSystemMessage(renderedPrompt),
    currentBlocks: [
      ...(input.prepared.currentBlocks ?? []),
      ...prepareRuntimeCurrentBlocks(input.session, sections),
    ],
    historyProjection: withRuntimeRequestProjection(input.prepared.historyProjection, sections),
    inputPolicy: input.prepared.inputPolicy,
    toolUpdate: input.preparedCall?.toolUpdate,
    ...(input.suffix === undefined ? {} : { suffix: input.suffix }),
    ...(input.allowNewOmissions === undefined ? {} : { allowNewOmissions: input.allowNewOmissions }),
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
