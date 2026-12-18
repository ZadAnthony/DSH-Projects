import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolGuard, ToolRegistry } from '@deepseek-ai/dsh-tools'
import { installBotCompaction } from './bot-compaction.ts'
import { onProjectRequestPrepare, type PreparedRequestContext, type ProjectPrepareInput } from './harness.ts'

export interface ProjectRolePromptSection {
  readonly name: string
  readonly order: number
  readonly text: string | (() => string)
  readonly complete?: boolean
  readonly interpolate?: boolean
}

export interface ProjectRoleHarnessOptions {
  readonly guard?: ToolGuard
  readonly executor?: ToolRegistry
  readonly systemPromptSection?: ProjectRolePromptSection
  readonly suppressRuntimeContext?: boolean
  readonly prepareRequest?: (
    input: ProjectPrepareInput,
    previous: PreparedRequestContext | undefined,
  ) => Promise<PreparedRequestContext | undefined> | PreparedRequestContext | undefined
  readonly compaction?: {
    readonly name: 'Memory' | 'Manager'
    readonly checkpoint: () => string
  }
}

/**
 * Shared role-harness registrar for dedicated Project agents (Memory Bot, Session Manager).
 * Installs guard, tool executor, system prompt section, runtime-context suppression,
 * request preparation hook, and optional bot compaction atomically with reverse-order disposal.
 */
export function installProjectRoleHarness(agent: Agent, options: ProjectRoleHarnessOptions): () => void {
  const disposers: Array<() => unknown> = []
  try {
    if (options.guard !== undefined) {
      disposers.push(agent.ctx.tools.guard(options.guard))
    }
    if (options.executor !== undefined) {
      disposers.push(agent.ctx.tools.setRoot(options.executor))
    }
    if (options.systemPromptSection !== undefined) {
      disposers.push(agent.ctx.systemPrompt.section(options.systemPromptSection))
    }
    if (options.suppressRuntimeContext === true) {
      disposers.push(agent.ctx.systemPrompt.suppressRuntimeContext())
      disposers.push(agent.ctx.on('system-prompt/assemble', async (_assembly, input, next) => {
        const assembly = await next()
        return input.agent !== agent ? assembly : { ...assembly, contexts: [] }
      }, { prepend: true }))
    }
    if (options.prepareRequest !== undefined) {
      disposers.push(onProjectRequestPrepare(agent, options.prepareRequest))
    }
    if (options.compaction !== undefined) {
      installBotCompaction(agent.ctx, agent, options.compaction)
    }
  } catch (error) {
    for (const release of disposers.toReversed()) release()
    throw error
  }
  return () => {
    for (const release of disposers.toReversed()) release()
  }
}
