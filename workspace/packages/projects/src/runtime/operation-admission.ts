import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'

import { MainAdmissionCoordinator } from '../continuity/admission.ts'
import type { MainAdmissionLease } from '../continuity/types.ts'
import type { ProjectTargetDeletionCut } from '../records/deletion-all.ts'
import type { ProjectStore } from '../records/records.ts'
import type { MainCarrierPreparation } from '../records/records-types.ts'
import { sameOwnedCreationHeader } from '../stock/control/identity.ts'
import { carrierSessions, type MembershipIndex } from './membership-index.ts'

export class ProjectDeletionCreationSettledError extends Error {}

export class ProjectsClosingError extends Error {
  constructor() {
    super('项目服务正在退出。')
    this.name = 'ProjectsClosingError'
  }
}

/** 初始保存归所属Agent scope；factory回滚不等待尚未开始的caller。 */
export class InitialSessionSave {
  private closing = false
  private pending: Promise<void> | undefined
  private release: (() => Promise<void>) | undefined

  install(ctx: Context): void {
    this.release = ctx.effect(() => () => {
      this.closing = true
      return this.pending
    }, 'projects.initial-session-save')
  }

  async run<T>(save: () => Promise<T>): Promise<T> {
    if (this.closing) throw new ProjectsClosingError()
    const settled = Promise.withResolvers<void>()
    this.pending = settled.promise
    try {
      return await save()
    } finally {
      // 原retire/rollback只在本责任解除后进行，不能让scope反等它自己。
      settled.resolve()
      const release = this.release
      this.release = undefined
      await release?.()
    }
  }
}

export interface OperationAdmissionDeps {
  readonly membership: MembershipIndex
  readonly store: ProjectStore
  readonly isDisposed: () => boolean
  readonly assertInitializing: () => void
  readonly prepareProjectInstructionsDeletion: (projectId: string) => {
    readonly drained: Promise<void>
    commit(): void
    release(): void
  }
  readonly suspendContinuity: (projectId: string) => Promise<void>
  readonly resumeContinuity: (projectId: string) => void
}

/** Tracks accepted operations, carrier creations, main admission leases, and deletion cuts. */
export class OperationAdmission {
  readonly creatingRoots = new Map<string, Promise<void>>()
  readonly projectDeletionCuts = new Map<string, { committed: boolean }>()
  readonly projectOperationKeys = new Map<string, symbol>()
  readonly targetDeletionCuts = new Map<string, { committed: boolean }>()
  readonly targetOperations = new Map<string | symbol, Set<Promise<unknown>>>()
  private readonly runtimeOperationKey = Symbol('projects accepted runtime operation')
  readonly mainAdmission: MainAdmissionCoordinator

  constructor(private readonly deps: OperationAdmissionDeps) {
    this.mainAdmission = new MainAdmissionCoordinator(
      (projectId, sessionId) => {
        const snapshot = this.deps.membership.snapshotsByProjectId.get(projectId)
        const session = snapshot?.sessions.find(row => row.id === sessionId)
        return snapshot === undefined || session === undefined || session.sourceLifecycle.kind !== 'available'
          ? undefined
          : { project: snapshot.project, session }
      },
      host => this.deps.membership.ownershipByHost.get(host),
      host => !this.deps.membership.withheldMainHosts.has(host),
    )
  }

  isCreatingCarrier(id: string): boolean {
    return this.creatingRoots.has(id)
  }

  /** P0 creation remains tracked by the same lifecycle owner as all domain creation. */
  async withCarrierCreation<T>(id: string, run: () => Promise<T>): Promise<T> {
    this.deps.assertInitializing()
    if (this.creatingRoots.has(id)) throw new Error('Project carrier is already being created')
    const settled = Promise.withResolvers<void>()
    this.creatingRoots.set(id, settled.promise)
    void settled.promise.catch(() => {})
    try {
      return await run()
    } catch (error) {
      settled.reject(error)
      throw error
    } finally {
      settled.resolve()
      if (this.creatingRoots.get(id) === settled.promise) this.creatingRoots.delete(id)
    }
  }

  assertTargetAdmitting(hostSessionId: string): void {
    const projectId = this.deps.membership.findProjectIdByHost(hostSessionId)
    if (
      (projectId !== undefined && this.projectDeletionCuts.has(projectId))
      || this.targetDeletionCuts.has(hostSessionId)
      || this.deps.membership.sourceDisposition.unavailable.has(SessionId(hostSessionId))
    ) {
      throw new Error('来源会话正在删除或已不可用，不能打开或投递。')
    }
  }

  /** Stable main targets acquire their exact host before any preparation await. */
  async withCurrentMainAdmission<T>(
    projectId: string,
    sessionId: string,
    operation: string,
    run: (lease: MainAdmissionLease) => Promise<T>,
  ): Promise<T> {
    const lease = await this.mainAdmission.acceptCurrent(projectId, sessionId, operation)
    try {
      lease.assertCurrent()
      return await run(lease)
    } finally {
      lease.release()
    }
  }

  /** Host-only accepted request boundary, shared with the original target-operation owner. */
  acceptOperation<T>(run: () => Promise<T>): Promise<T> {
    if (this.deps.isDisposed()) return Promise.reject(new ProjectsClosingError())
    return this.trackAcceptedOperation(this.runtimeOperationKey, run)
  }

  acceptProjectOperation<T>(projectId: string, run: () => Promise<T>): Promise<T> {
    if (this.deps.isDisposed()) return Promise.reject(new ProjectsClosingError())
    if (
      this.projectDeletionCuts.has(projectId)
      || this.deps.membership.snapshotsByProjectId.get(projectId)?.project.sourceLifecycle !== undefined
    ) {
      return Promise.reject(new Error('项目正在删除或已不可用。'))
    }
    let key = this.projectOperationKeys.get(projectId)
    if (key === undefined) {
      key = Symbol(projectId)
      this.projectOperationKeys.set(projectId, key)
    }
    return this.acceptOperation(() => this.trackAcceptedOperation(key!, run))
  }

  withTargetOperation<T>(hostSessionId: string, run: () => Promise<T>): Promise<T> {
    if (this.deps.isDisposed()) return Promise.reject(new ProjectsClosingError())
    this.assertTargetAdmitting(hostSessionId)
    return this.trackAcceptedOperation(hostSessionId, run)
  }

  private trackAcceptedOperation<T>(key: string | symbol, run: () => Promise<T>): Promise<T> {
    const pending = this.targetOperations.get(key) ?? new Set<Promise<unknown>>()
    this.targetOperations.set(key, pending)
    const operation = Promise.withResolvers<T>()
    pending.add(operation.promise)
    // 先登记责任，再同步进入原动作，包含首个Store/workspace await之前的写入。
    try {
      Promise.resolve(run()).then(operation.resolve, operation.reject)
    } catch (error) {
      operation.reject(error)
    }
    void operation.promise.finally(() => {
      pending.delete(operation.promise)
      if (pending.size === 0 && this.targetOperations.get(key) === pending) this.targetOperations.delete(key)
    }).catch(() => {})
    return operation.promise
  }

  prepareProjectDeletion(projectId: string): ProjectTargetDeletionCut & { readonly continuitySettled: Promise<void> } {
    const instructions = this.deps.prepareProjectInstructionsDeletion(projectId)
    const cut = this.projectDeletionCuts.get(projectId) ?? { committed: false }
    this.projectDeletionCuts.set(projectId, cut)
    const suspended = this.deps.suspendContinuity(projectId)
    const key = this.projectOperationKeys.get(projectId)
    const pending = [...(key === undefined ? [] : this.targetOperations.get(key) ?? [])]
    const accepted = Promise.allSettled(pending).then(results => {
      const errors = results.flatMap(row =>
        row.status === 'rejected' && !(row.reason instanceof ProjectDeletionCreationSettledError) ? [row.reason] : [],
      )
      if (errors.length) throw new AggregateError(errors, '本项目已接纳保存/创建未确认。')
    })
    const drained = Promise.allSettled([accepted, instructions.drained, suspended]).then(results => {
      const errors = results.flatMap(row => row.status === 'rejected' ? [row.reason] : [])
      if (errors.length) throw new AggregateError(errors, '本项目指令/已接纳操作/接力结算未确认。')
    })
    return {
      drained,
      continuitySettled: suspended,
      commit: () => {
        instructions.commit()
        cut.committed = true
        this.projectOperationKeys.delete(projectId)
      },
      release: () => {
        instructions.release()
        if (!cut.committed && this.projectDeletionCuts.get(projectId) === cut) {
          this.projectDeletionCuts.delete(projectId)
          const project = this.deps.membership.snapshotsByProjectId.get(projectId)?.project
          if (!this.deps.isDisposed() && project !== undefined && project.sourceLifecycle === undefined && !project.archived) {
            this.deps.resumeContinuity(projectId)
          }
        }
      },
    }
  }

  prepareExecutionDeletionTarget(
    projectId: string,
    sessionId: string,
    hostSessionId: string,
    preparation?: MainCarrierPreparation,
  ): ProjectTargetDeletionCut {
    const source = this.deps.membership.snapshotsByProjectId.get(projectId)?.sessions.find(item => item.id === sessionId)
    const reserved = preparation === undefined
      ? undefined
      : source?.mainPreparations?.find(
        item => item.attemptId === preparation.attemptId && item.toHostSessionId === hostSessionId && item.state !== 'committed',
      )
    if (
      source === undefined
      || (preparation === undefined && !carrierSessions(source).some(carrier => carrier.hostSessionId === hostSessionId))
      || (preparation !== undefined && (source.role !== 'main' || reserved === undefined || !sameOwnedCreationHeader(reserved.fromHeader, preparation.fromHeader)))
    ) {
      throw new Error('删除来源归属已变化。')
    }
    // 未发布root仍归Store的准确reservation，不借carrier成员资格授予删除权。
    const ownership = preparation === undefined
      ? Promise.resolve()
      : this.deps.store.resolveHostOwnership(hostSessionId).then(owner => {
        if (
          owner?.kind !== 'preparation'
          || owner.project.id !== projectId
          || owner.session.id !== sessionId
          || owner.session.role !== 'main'
          || owner.preparation.attemptId !== preparation.attemptId
          || owner.preparation.toHostSessionId !== hostSessionId
          || !sameOwnedCreationHeader(owner.preparation.fromHeader, preparation.fromHeader)
          || (preparation.toHeader !== undefined && (owner.preparation.toHeader === undefined || !sameOwnedCreationHeader(owner.preparation.toHeader, preparation.toHeader)))
        ) {
          throw new Error('删除准备物的原Store身份已变化。')
        }
      })
    const previous = this.targetDeletionCuts.get(hostSessionId)
    const cut = { committed: previous?.committed ?? false }
    this.targetDeletionCuts.set(hostSessionId, cut)
    const drained = Promise.allSettled([ownership, ...(this.targetOperations.get(hostSessionId) ?? [])]).then(results => {
      const failures = results.flatMap(row => row.status === 'rejected' ? [row.reason] : [])
      if (failures.length) throw new AggregateError(failures, '目标身份或已接纳保存未确认。')
    })
    let settled = false
    return {
      drained,
      commit: () => {
        if (settled) throw new Error('删除切点已结算。')
        settled = true
        cut.committed = true
      },
      release: () => {
        if (settled) throw new Error('删除切点已结算。')
        settled = true
        if (!cut.committed && this.targetDeletionCuts.get(hostSessionId) === cut) {
          this.targetDeletionCuts.delete(hostSessionId)
        }
      },
    }
  }

  drainTargetOperations(ids: readonly string[]): Promise<void> {
    const pending = ids.flatMap(id => [...(this.targetOperations.get(id) ?? [])])
    return Promise.allSettled(pending).then(results => {
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, '所选目标已接纳保存未确认。')
    })
  }
}
