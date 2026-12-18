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

Adapted from DeepSeek DSH 181d6850adc0aee018af2e4d66def7f42f23e3be
packages/core/tool-registry-ptc/src/index.ts
*/
/** Scoped 0.3.0-rc.3 tool registries with Projects' streaming durability boundary. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolProviderResult } from '@deepseek-ai/dsh-system-prompt'
import { Config as NativeConfig, NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'
import {
  CodeResetFailedError,
  Config as PtcConfig,
  renderToolsSdk,
  type PtcToolRegistryOptions,
} from '@deepseek-ai/dsh-tool-registry-ptc'
import { createRunCodeTransport, requirePtcRuntime, requireRuntimeLanguage } from '@deepseek-ai/dsh-tool-registry-ptc/src/ptc.ts'
import { PtcCalls } from '@deepseek-ai/dsh-tool-registry-ptc/src/ptc-calls.ts'
import {
  RUN_CODE_NAME,
  projectToolSchema,
  type ToolDefinition,
  type ToolRegistry,
  type ToolStep,
} from '@deepseek-ai/dsh-tools'
import { ToolEntries } from '@deepseek-ai/dsh-tools/pipeline'
import { ProjectExecutionPipeline } from './runtime.ts'

const PTC_ONLY_INSTRUCTION = `\`${RUN_CODE_NAME}\` is the only tool you can call directly — a tool call naming any other tool fails. Reach every tool the SDK declares below from inside the program.`

const offersBinding = Symbol('PTC SDK binding lookup')
interface ProgramTool extends ToolDefinition {
  [offersBinding]?: (definition: ToolDefinition, agent: Agent) => boolean
}

/** Whether an entry is `definition` or was derived from it through `origin`. */
function derivesFrom(entry: ToolDefinition | undefined, definition: ToolDefinition): boolean {
  for (let current = entry; current !== undefined; current = current.origin) {
    if (current === definition) return true
  }
  return false
}

/**
 * Native root registry for Projects. Preserves compatibility with role
 * subclasses that filter or annotate tool definitions via `describe()` while
 * returning stable `ToolDefinition` references so `ToolStep.declares()` holds.
 */
export class ProjectNativeToolExecutor extends NativeToolRegistry {
  private readonly describedVariants = new WeakMap<ToolDefinition, Map<string, ToolDefinition>>()
  private capturingDescribed: readonly ToolDefinition[] | undefined

  constructor(_ctx?: Context, _projectMaxParallel?: () => number) {
    super('projects-native-tool-registry')
  }

  describe(tools: readonly ToolDefinition[]): ToolProviderResult {
    this.capturingDescribed = tools
    return {
      schemas: tools.map(definition => projectToolSchema(definition, false)),
      knownNames: tools.map(definition => definition.name),
    }
  }

  override get(name: string, scope?: ScopeKey): ToolDefinition | undefined {
    if (this.describe === ProjectNativeToolExecutor.prototype.describe) {
      return super.get(name, scope)
    }
    return this.resolveDescribed(scope).find(tool => tool.name === name)
  }

  override getAll(scope?: ScopeKey): readonly ToolDefinition[] {
    if (this.describe === ProjectNativeToolExecutor.prototype.describe) {
      return super.getAll(scope)
    }
    return this.resolveDescribed(scope)
  }

  private resolveDescribed(scope?: ScopeKey): readonly ToolDefinition[] {
    const base = super.getAll(scope)
    const baseByName = new Map(base.map(tool => [tool.name, tool]))
    this.capturingDescribed = undefined
    this.describe(base)
    const captured = this.capturingDescribed as readonly ToolDefinition[] | undefined
    this.capturingDescribed = undefined
    if (captured === undefined) return base
    return captured.map((candidate) => {
      const original = baseByName.get(candidate.name)
      if (original === undefined || candidate === original || candidate.execute !== original.execute) {
        return candidate
      }
      let variants = this.describedVariants.get(original)
      if (variants === undefined) {
        variants = new Map()
        this.describedVariants.set(original, variants)
      }
      const key = candidate.description
      const existing = variants.get(key)
      if (existing !== undefined) return existing
      const stable: ToolDefinition = { ...candidate, origin: original }
      variants.set(key, stable)
      return stable
    })
  }
}

/**
 * Derived from the 0.3.0-rc.3 `PtcToolRegistry`. The official transport
 * factory and `PtcCalls` own program execution and nested dispatch, using
 * `ProjectExecutionPipeline` so every nested call retains Projects' token
 * binding and durability barrier.
 */
export class ProjectPtcExecutor implements ToolRegistry {
  static readonly Config = PtcConfig

  private readonly bindingEntries: ToolEntries
  private readonly stepBindings = new WeakMap<ToolStep, ReadonlyMap<string, ToolDefinition>>()
  private readonly pipeline: ProjectExecutionPipeline
  private readonly calls: PtcCalls
  private readonly entry: ProgramTool
  private readonly options: PtcToolRegistryOptions

  constructor(
    private readonly ctx: Context,
    optionsOrConfig: Partial<PtcToolRegistryOptions> | Partial<PtcConfig> = {},
  ) {
    const options: PtcToolRegistryOptions = 'name' in optionsOrConfig && typeof optionsOrConfig.name === 'string'
      ? optionsOrConfig as PtcToolRegistryOptions
      : { name: RUN_CODE_NAME, config: optionsOrConfig as Partial<PtcConfig>, host: 'bound' }
    this.options = options
    const runtime: PtcRuntime | undefined = options.runtime === undefined ? undefined : requireRuntimeLanguage(options.runtime)
    const config = PtcConfig(options.config ?? {})
    const name = options.name
    this.bindingEntries = new ToolEntries(`PTC registry "${name}"`)
    this.calls = new PtcCalls(ctx)
    this.pipeline = new ProjectExecutionPipeline(ctx, {
      get: (called, scope, toolStep) => this.binding(called, scope, toolStep),
    })
    this.entry = createRunCodeTransport(ctx, this.pipeline, config, this.calls, {
      name,
      ...options.description === undefined ? {} : { description: options.description },
      ...options.host === undefined ? {} : { host: options.host },
      runtime: runtime === undefined ? () => requirePtcRuntime(ctx) : () => runtime,
      sandboxMode: () => (runtime ?? ctx.get('ptcRuntime'))?.sandboxMode,
      bindings: exec => this.bindings(exec.agent, exec.toolStep),
      visible: agent => ctx.tools.getAll(agent).some((root: ProgramTool) =>
        derivesFrom(root, this.entry) || root[offersBinding]?.(this.entry, agent) === true),
    })
    this.entry[offersBinding] = (definition, agent) => this.bindingEntries.get(definition.name, agent) === definition
  }

  register(tool: ToolDefinition): () => void {
    return this.bindingEntries.register(tool)
  }

  include(registry: Pick<ToolRegistry, 'get' | 'getAll'>): () => void {
    return this.bindingEntries.include(registry)
  }

  get(name: string): ToolDefinition | undefined {
    return name === this.entry.name ? this.entry : undefined
  }

  getAll(): readonly ToolDefinition[] {
    return [this.entry]
  }

  bindings(scope?: ScopeKey, toolStep?: ToolStep): readonly ToolDefinition[] {
    return toolStep === undefined ? this.bindingEntries.resolveAll(scope) : [...this.declaredBindings(toolStep).values()]
  }

  declaredBy(toolStep: ToolStep | undefined): boolean {
    return toolStep?.declarations.some(declared => derivesFrom(declared, this.entry)) === true
  }

  renderSdk(toolStep: ToolStep): string {
    const runtime = this.options.runtime ?? requirePtcRuntime(this.ctx)
    return renderToolsSdk(this.bindings(toolStep.agent, toolStep).map(definition => ({
      ...projectToolSchema(definition, false),
      output: definition.output.schema,
    })), runtime.programFormat)
  }

  async reset(agent: Agent): Promise<void> {
    const runtime = this.options.runtime ?? requirePtcRuntime(this.ctx)
    if (!runtime.retainsState) throw new CodeResetFailedError('The PTC runtime does not retain an environment')
    try {
      await this.calls.reset(agent.session.id, () => runtime.release(agent))
    } catch (error) {
      throw new CodeResetFailedError(`Program environment reset failed: ${errorMessage(error)}. State may not be cleared; retry the host reset before running more code.`)
    }
  }

  mountRoot(): () => void {
    const { ctx } = this
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const registry = this
    return ctx.effect(function* () {
      yield ctx.tools.setRoot(registry)
      yield ctx.systemPrompt.section({
        name: 'tools:ptc-only',
        order: ctx.systemPrompt.getSectionOrder('PTC_ONLY'),
        interpolate: false,
        text: ({ toolStep }) => registry.declaredBy(toolStep) ? PTC_ONLY_INSTRUCTION : '',
      })
      yield ctx.systemPrompt.section({
        name: 'tools:sdk',
        order: ctx.systemPrompt.getSectionOrder('TOOLS_SDK'),
        interpolate: false,
        text: ({ toolStep }) => toolStep !== undefined && registry.declaredBy(toolStep) ? registry.renderSdk(toolStep) : '',
      })
    }, 'ptc-tool-registry.root')
  }

  private binding(name: string, scope: ScopeKey | undefined, toolStep: ToolStep | undefined): ToolDefinition | undefined {
    const current = this.bindingEntries.get(name, scope)
    if (current === undefined || toolStep === undefined) return current
    return this.declaredBindings(toolStep).get(name) === current ? current : undefined
  }

  private declaredBindings(toolStep: ToolStep): ReadonlyMap<string, ToolDefinition> {
    let declared = this.stepBindings.get(toolStep)
    if (declared === undefined) {
      declared = new Map(this.bindingEntries.resolveAll(toolStep.agent).map(definition => [definition.name, definition]))
      this.stepBindings.set(toolStep, declared)
    }
    return declared
  }
}

export const ProjectsNativeToolExecutorPlugin = {
  name: 'native-tool-registry',
  inject: ['tools'],
  Config: NativeConfig,
  apply(ctx: Context, config?: NativeConfig) {
    const root = new ProjectNativeToolExecutor(ctx)
    if (config?.allow === undefined) {
      ctx.tools.setRoot(root)
      return
    }
    const allowed = new Set(config.allow)
    ctx.tools.setRoot({
      register: root.register.bind(root),
      include: root.include.bind(root),
      get: (name, scope) => allowed.has(name) ? root.get(name, scope) : undefined,
      getAll: scope => root.getAll(scope).filter(tool => allowed.has(tool.name)),
    })
  },
}

export const ProjectsPtcExecutorPlugin = {
  name: 'ptc-tool-registry',
  inject: ['tools', 'systemPrompt', 'ptcRuntime'],
  Config: PtcConfig,
  apply(ctx: Context, config: PtcConfig) {
    new ProjectPtcExecutor(ctx, { name: RUN_CODE_NAME, config, host: 'bound' }).mountRoot()
  },
}
