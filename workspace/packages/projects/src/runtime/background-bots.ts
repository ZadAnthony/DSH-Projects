import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'

import type { ProjectExecutionLifecycle } from '../core/lifecycle-runtime.ts'
import type { ProjectMemoryNotice } from '../memory/memory-types.ts'
import type { ProjectMemoryBatchOwner } from '../memory-bot/owner.ts'
import type { ProjectBackgroundBotStatus } from '../public-types.ts'
import type { ProjectStore } from '../records/records.ts'
import type { Project, ProjectMembership } from '../records/records-types.ts'
import type { ProjectsRuntimeComposition } from '../stock/project-ports.ts'
import {
  InitialSessionSave,
  ProjectDeletionCreationSettledError,
  ProjectsClosingError,
  type OperationAdmission,
} from './operation-admission.ts'

interface ProjectWorkspace {
  readonly cwd: string
  /** Only present when this create attempt made the default Project artifacts directory. */
  readonly freshDefaultArtifactsPath?: string
}

export interface BackgroundBotManagerDeps {
  readonly ctx: Context
  readonly dataRoot: string
  readonly store: ProjectStore
  readonly lifecycle: ProjectExecutionLifecycle
  readonly composition: ProjectsRuntimeComposition
  readonly admission: OperationAdmission
  readonly handles: Map<string, AgentHandle>
  readonly memoryModel?: AgentOptions
  readonly sessionManagerModel?: AgentOptions
  readonly isDisposed: () => boolean
  readonly assertReady: () => void
  readonly assertInitializing: () => void
  readonly requireProject: (projectId: string) => Promise<Project>
  readonly installProjectAgentScope: (agent: Agent, membership: ProjectMembership) => Promise<void>
}

export interface BackgroundBotStatusSources {
  readonly memoryBatches: Pick<ProjectMemoryBatchOwner, 'readStatus' | 'retryQuarantined'>
  readonly continuity?: {
    readonly readProjectStatus?: (projectId: string) => ProjectBackgroundBotStatus['sessionManager']
  }
}

/** Manages background Memory Bot and Session Manager bot lifecycles and memory change notices. */
export class BackgroundBotManager {
  private readonly botCreations = new Map<string, Promise<Agent>>()
  private readonly memoryNoticeListeners = new Map<string, Set<(notice: ProjectMemoryNotice | undefined) => void>>()

  constructor(private readonly deps: BackgroundBotManagerDeps) {}

  publishMemoryNotice(notice: ProjectMemoryNotice): void {
    for (const listener of this.memoryNoticeListeners.get(notice.projectId) ?? []) listener(notice)
  }

  /** 只传订阅后的真实结果；重连不重放旧成功。 */
  async *watchMemoryChanges(projectId: string, signal: AbortSignal): AsyncIterable<ProjectMemoryNotice> {
    await this.deps.requireProject(projectId)
    signal.throwIfAborted()
    const queue: ProjectMemoryNotice[] = []
    let wake: (() => void) | undefined
    const listeners = this.memoryNoticeListeners.get(projectId) ?? new Set<(notice: ProjectMemoryNotice | undefined) => void>()
    this.memoryNoticeListeners.set(projectId, listeners)
    const listener = (notice: ProjectMemoryNotice | undefined) => {
      if (notice !== undefined) queue.push(notice)
      wake?.()
    }
    const abort = () => wake?.()
    listeners.add(listener)
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!signal.aborted && !this.deps.isDisposed()) {
        const notice = queue.shift()
        if (notice !== undefined) {
          yield notice
          continue
        }
        await new Promise<void>(resolve => { wake = resolve })
        wake = undefined
      }
    } finally {
      listeners.delete(listener)
      signal.removeEventListener('abort', abort)
      if (listeners.size === 0) this.memoryNoticeListeners.delete(projectId)
    }
  }

  clearNoticeListeners(): void {
    for (const listeners of this.memoryNoticeListeners.values()) {
      for (const listener of listeners) listener(undefined)
      listeners.clear()
    }
    this.memoryNoticeListeners.clear()
  }

  ensureSessionManager(projectId: string): Promise<Agent> {
    return this.ensureBackgroundBot(projectId, 'session-manager')
  }

  ensureMemoryBot(projectId: string): Promise<Agent> {
    return this.ensureBackgroundBot(projectId, 'memory')
  }

  async readBackgroundBotStatus(
    projectId: string,
    sources: Pick<BackgroundBotStatusSources, 'memoryBatches' | 'continuity'>,
    signal?: AbortSignal,
  ): Promise<ProjectBackgroundBotStatus> {
    this.deps.assertReady()
    signal?.throwIfAborted()
    await this.deps.requireProject(projectId)
    signal?.throwIfAborted()
    const memoryBot = await sources.memoryBatches.readStatus(projectId, signal)
    signal?.throwIfAborted()
    return {
      projectId,
      memoryBot,
      sessionManager: normalizeSessionManagerStatus(sources.continuity?.readProjectStatus?.(projectId)),
    }
  }

  async retryBackgroundMemoryBot(
    projectId: string,
    sources: BackgroundBotStatusSources,
    signal?: AbortSignal,
  ): Promise<ProjectBackgroundBotStatus> {
    this.deps.assertReady()
    signal?.throwIfAborted()
    const project = await this.deps.requireProject(projectId)
    if (project.archived) throw new Error('项目已归档，未重试记忆批次。')
    signal?.throwIfAborted()
    const memoryBot = await sources.memoryBatches.retryQuarantined(projectId, signal)
    signal?.throwIfAborted()
    return {
      projectId,
      memoryBot,
      sessionManager: normalizeSessionManagerStatus(sources.continuity?.readProjectStatus?.(projectId)),
    }
  }

  ensureBackgroundBot(projectId: string, role: 'memory' | 'session-manager'): Promise<Agent> {
    const key = role === 'memory' ? projectId : `${role}:${projectId}`
    const previous = this.botCreations.get(key)
    if (previous !== undefined) return previous
    const operation = this.deps.admission.acceptProjectOperation(projectId, () => this.createOrResumeMemoryBot(projectId, role))
    this.botCreations.set(key, operation)
    void operation.finally(() => {
      if (this.botCreations.get(key) === operation) this.botCreations.delete(key)
    }).catch(() => {})
    return operation
  }

  private async createOrResumeMemoryBot(projectId: string, role: 'memory' | 'session-manager' = 'memory'): Promise<Agent> {
    this.deps.assertReady()
    const route = role === 'memory' ? this.deps.memoryModel : this.deps.sessionManagerModel
    if (!route?.provider || !route.model) {
      throw new Error(role === 'memory'
        ? '共享记忆后台模型route尚未明确配置，未沿用工作默认模型。'
        : '会话管理后台模型route尚未明确配置，未沿用工作默认模型。')
    }
    if (this.deps.admission.projectDeletionCuts.has(projectId) || !this.deps.lifecycle.canBindProject(projectId)) {
      throw new Error('项目生命周期已关闭后台新接纳。')
    }
    const snapshot = await this.deps.store.getSnapshot(projectId)
    this.deps.assertInitializing()
    if (snapshot.project.archived) throw new Error('项目已归档。')
    let session = snapshot.sessions.find(item => item.role === role)
    if (session !== undefined) {
      const live = this.deps.ctx.agents.get(SessionId(session.hostSessionId))
      if (live !== undefined) {
        await this.deps.installProjectAgentScope(live, { project: snapshot.project, session })
        return live
      }
    }
    const fresh = session === undefined
    const id = SessionId(session?.hostSessionId ?? `project-${role}-${randomUUID()}`)
    const creation = Promise.withResolvers<void>()
    this.deps.admission.creatingRoots.set(id, creation.promise)
    void creation.promise.catch(() => {})
    try {
      if (session === undefined) {
        session = await this.deps.store.bindSession(projectId, {
          role,
          title: role === 'memory' ? '共享记忆后台维护' : '主会话管理后台',
          hostSessionId: id,
        })
      }
      this.deps.assertInitializing()
      const membership = { project: snapshot.project, session }
      const initialSave = new InitialSessionSave()
      const setup = async (agentCtx: Context, agent: Agent) => {
        initialSave.install(agentCtx)
        await this.deps.installProjectAgentScope(agent, membership)
      }
      const handle = fresh
        ? await this.deps.ctx.agents.create({
          sessionId: id,
          meta: { cwd: (await this.workspaceFor(snapshot.project)).cwd },
          agentOptions: route,
          setup,
        })
        : await this.deps.ctx.agents.resume({ resumeSessionId: id, agentOptions: route, setup })
      this.deps.handles.set(session.hostSessionId, handle)
      try {
        await initialSave.run(async () => {
          this.deps.assertInitializing()
          if (fresh) this.deps.ctx.sessionTitle.rename(handle.agent.session, membership.session.title)
          if (!await this.deps.ctx.sessions.flush(handle.agent.session)) throw new Error('后台会话初始持久化未确认。')
        })
      } catch (error) {
        if (error instanceof ProjectsClosingError) {
          const stopped = await this.deps.composition.ports.control.retire(id, { handle })
          if (stopped.status !== 'stopped') throw new Error('后台晚创建关闭未确认。')
        }
        throw error
      }
      if (!this.deps.lifecycle.canDrive(session.hostSessionId) || this.deps.isDisposed()) {
        const stopped = await this.deps.composition.ports.control.retire(id, { handle })
        if (stopped.status !== 'stopped') throw new Error('后台晚创建关闭未确认。')
        if (this.deps.isDisposed()) throw new ProjectsClosingError()
        throw new ProjectDeletionCreationSettledError('后台晚创建已关闭。')
      }
      return handle.agent
    } catch (error) {
      if (error instanceof ProjectDeletionCreationSettledError) creation.resolve()
      else creation.reject(error)
      throw error
    } finally {
      creation.resolve()
      this.deps.admission.creatingRoots.delete(id)
    }
  }

  private async workspaceFor(project: Project, selectedWorkspace?: string | null): Promise<ProjectWorkspace> {
    const artifacts = join(this.deps.dataRoot, project.id, 'artifacts')
    const created = await mkdir(artifacts, { recursive: true })
    return {
      cwd: selectedWorkspace === null ? artifacts : selectedWorkspace ?? project.workspace?.path ?? artifacts,
      ...(created === undefined ? {} : { freshDefaultArtifactsPath: artifacts }),
    }
  }
}

function normalizeSessionManagerStatus(
  status: ProjectBackgroundBotStatus['sessionManager'] | undefined,
): ProjectBackgroundBotStatus['sessionManager'] {
  if (status === undefined) return {}
  return {
    ...(status.lastOutcome === undefined ? {} : { lastOutcome: status.lastOutcome }),
    ...(status.lastAction === undefined ? {} : { lastAction: status.lastAction }),
    ...(status.lastError === undefined ? {} : { lastError: status.lastError }),
    ...(status.updatedAt === undefined ? {} : { updatedAt: status.updatedAt }),
  }
}
