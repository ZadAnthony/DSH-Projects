import { SessionId } from '@deepseek-ai/dsh-session'

import type {
  ProjectHostOwnership,
  ProjectMembership,
  ProjectRecordSnapshot,
  ProjectSession,
  ProjectSnapshot,
} from '../records/records-types.ts'
import type {
  ProjectSourceDispositionSnapshot,
  ProjectSourceExecutionDisposition,
} from '../stock/project-ports.ts'

export interface MembershipIndexDeps {
  readonly publishDisposition: (snapshot: ProjectSourceDispositionSnapshot) => void
  readonly sourceEntries: (
    session: ProjectSession,
    projectArchived: boolean,
  ) => Iterable<[SessionId, ProjectSourceExecutionDisposition]>
}

/** In-memory membership, host ownership, snapshot, and catalog disposition caches. */
export class MembershipIndex {
  readonly membershipsByHostSessionId = new Map<string, ProjectMembership>()
  /** Last committed Project snapshots, used synchronously by dynamic prompt context. */
  readonly snapshotsByProjectId = new Map<string, ProjectSnapshot>()
  readonly ownershipByHost = new Map<string, ProjectHostOwnership>()
  readonly withheldMainHosts = new Set<string>()
  readonly catalogListeners = new Set<() => void>()

  catalogSnapshot: ReadonlySet<SessionId> = new Set()
  sourceDisposition: ProjectSourceDispositionSnapshot = {
    generation: 0,
    claimed: new Set(),
    unavailable: new Map(),
  }
  modelInitializationErrors: ReadonlyMap<SessionId, Error> = new Map()

  constructor(private readonly deps: MembershipIndexDeps) {}

  carrierRoot(id: string): string | undefined {
    return this.sourceDisposition.execution?.get(SessionId(id))?.rootSessionId
  }

  findProjectIdByHost(hostSessionId: string): string | undefined {
    return (
      this.membershipsByHostSessionId.get(hostSessionId)?.project.id
      ?? [...this.snapshotsByProjectId.values()].find(snapshot =>
        snapshot.sessions.some(row => carrierSessions(row).some(carrier => carrier.hostSessionId === hostSessionId)),
      )?.project.id
    )
  }

  replaceAllMemberships(memberships: readonly ProjectMembership[]): void {
    this.membershipsByHostSessionId.clear()
    this.ownershipByHost.clear()
    for (const snapshot of this.snapshotsByProjectId.values()) this.insertCarrierMemberships(snapshot)
    for (const membership of memberships) {
      if (!this.membershipsByHostSessionId.has(membership.session.hostSessionId)) {
        this.membershipsByHostSessionId.set(membership.session.hostSessionId, membership)
      }
    }
    this.publishCatalogSnapshot()
  }

  /** Replace multiple Project snapshots in one O(P*S) pass and publish the catalog snapshot once. */
  replaceAllProjectMemberships(snapshots: readonly ProjectSnapshot[]): void {
    if (snapshots.length === 0) {
      this.publishCatalogSnapshot()
      return
    }
    const unique = new Map<string, ProjectSnapshot>()
    for (const snapshot of snapshots) unique.set(snapshot.project.id, snapshot)
    if (this.membershipsByHostSessionId.size > 0) {
      for (const [hostSessionId, membership] of this.membershipsByHostSessionId) {
        if (unique.has(membership.project.id)) this.membershipsByHostSessionId.delete(hostSessionId)
      }
    }
    if (this.ownershipByHost.size > 0) {
      for (const [host, ownership] of this.ownershipByHost) {
        if (unique.has(ownership.project.id)) this.ownershipByHost.delete(host)
      }
    }
    for (const snapshot of unique.values()) {
      this.snapshotsByProjectId.set(snapshot.project.id, snapshot)
      this.insertCarrierMemberships(snapshot)
    }
    this.publishCatalogSnapshot()
  }

  replaceProjectMembership(snapshot: ProjectRecordSnapshot): void {
    this.snapshotsByProjectId.set(snapshot.project.id, snapshot)
    for (const [hostSessionId, membership] of this.membershipsByHostSessionId) {
      if (membership.project.id === snapshot.project.id) this.membershipsByHostSessionId.delete(hostSessionId)
    }
    this.cacheCarrierMemberships(snapshot)
    this.publishCatalogSnapshot()
  }

  cacheCarrierMemberships(snapshot: ProjectRecordSnapshot): void {
    for (const [host, ownership] of this.ownershipByHost) {
      if (ownership.project.id === snapshot.project.id) this.ownershipByHost.delete(host)
    }
    this.insertCarrierMemberships(snapshot)
  }

  private insertCarrierMemberships(snapshot: ProjectRecordSnapshot): void {
    for (const session of snapshot.sessions) {
      for (const carrier of session.carriers ?? []) {
        this.ownershipByHost.set(carrier.hostSessionId, {
          kind: carrier.isCurrent ? 'current' : 'historical',
          project: snapshot.project,
          session,
          carrier,
        })
      }
      for (const preparation of session.mainPreparations ?? []) {
        if (preparation.state !== 'committed') {
          this.ownershipByHost.set(preparation.toHostSessionId, {
            kind: 'preparation',
            project: snapshot.project,
            session,
            preparation,
          })
        }
      }
    }
    for (const session of snapshot.sessions) {
      for (const carrier of session.carriers ?? [{
        hostSessionId: session.hostSessionId,
        sourceLifecycle: session.sourceLifecycle,
        ownedLifecycle: session.ownedLifecycle,
      }]) {
        if (carrier.sourceLifecycle.kind !== 'available') continue
        this.membershipsByHostSessionId.set(carrier.hostSessionId, {
          project: snapshot.project,
          session: {
            ...session,
            archived: session.archived || hasPendingSourceDeletion(session) || ('closed' in carrier && carrier.closed !== undefined),
            hostSessionId: carrier.hostSessionId,
            sourceLifecycle: carrier.sourceLifecycle,
            ownedLifecycle: carrier.ownedLifecycle,
          },
        })
      }
    }
  }

  /** Drop only local cache/catalog state after Store proved a just-created Project is empty and removed. */
  forgetProject(projectId: string): void {
    this.snapshotsByProjectId.delete(projectId)
    for (const [hostSessionId, membership] of this.membershipsByHostSessionId) {
      if (membership.project.id === projectId) this.membershipsByHostSessionId.delete(hostSessionId)
    }
    for (const [host, ownership] of this.ownershipByHost) {
      if (ownership.project.id === projectId) this.ownershipByHost.delete(host)
    }
    this.publishCatalogSnapshot()
  }

  /** Replace the immutable source snapshot before notifying Session Controller subscribers. */
  publishCatalogSnapshot(): void {
    const claimed = new Set<SessionId>()
    const unavailable = new Map<SessionId, { readonly sourceRevision: number }>()
    const userAddressable = new Set<SessionId>()
    const nativeScheduleExcluded = new Set<SessionId>()
    const execution = new Map<SessionId, ProjectSourceExecutionDisposition>()
    for (const snapshot of this.snapshotsByProjectId.values()) {
      for (const logical of snapshot.sessions) {
        for (const preparation of logical.mainPreparations ?? []) {
          if (preparation.state === 'committed') continue
          const id = SessionId(preparation.toHostSessionId)
          claimed.add(id)
          nativeScheduleExcluded.add(id)
          if (preparation.sourceLifecycle !== undefined) unavailable.set(id, { sourceRevision: logical.revision })
          execution.set(id, { state: 'readonly', rootSessionId: id })
          if (preparation.sourceLifecycle !== undefined && preparation.sourceLifecycle.kind !== 'available') {
            for (const member of preparation.sourceLifecycle.ownedDeletion?.members ?? []) {
              const child = SessionId(member.header.id)
              claimed.add(child)
              nativeScheduleExcluded.add(child)
              unavailable.set(child, { sourceRevision: logical.revision })
              execution.set(child, { state: 'readonly', rootSessionId: id })
            }
          }
        }
      }
      for (const logical of snapshot.sessions) {
        for (const session of carrierSessions(logical)) {
          const id = SessionId(session.hostSessionId)
          claimed.add(id)
          nativeScheduleExcluded.add(id)
          if (session.role === 'main' || session.role === 'execution') userAddressable.add(id)
          if (session.sourceLifecycle.kind !== 'available' || hasPendingSourceDeletion(logical)) {
            unavailable.set(id, { sourceRevision: session.revision })
          }
          if (session.sourceLifecycle.kind === 'available' && !hasPendingSourceDeletion(logical)) {
            for (const [targetId, disposition] of this.deps.sourceEntries(session, snapshot.project.archived)) {
              execution.set(targetId, disposition)
              claimed.add(targetId)
              if (session.role === 'main' || session.role === 'execution') userAddressable.add(targetId)
            }
          }
          // The root Store owns the finite native roster even after a member log is gone.
          if (session.sourceLifecycle.kind !== 'available' || hasPendingSourceDeletion(logical)) {
            for (const member of session.sourceLifecycle.kind === 'available'
              ? session.ownedLifecycle?.members ?? []
              : session.sourceLifecycle.ownedDeletion?.members ?? []) {
              const childId = SessionId(member.header.id)
              claimed.add(childId)
              if (session.role === 'main' || session.role === 'execution') userAddressable.add(childId)
              unavailable.set(childId, { sourceRevision: session.revision })
            }
          }
        }
      }
    }
    this.catalogSnapshot = claimed
    this.sourceDisposition = {
      generation: this.sourceDisposition.generation + 1,
      claimed,
      unavailable,
      userAddressable,
      nativeScheduleExcluded,
      execution,
    }
    this.deps.publishDisposition(this.sourceDisposition)
    for (const listener of [...this.catalogListeners]) listener()
  }

  collectDisposalHostIds(handleKeys: Iterable<string>, creatingRootKeys: Iterable<string>): string[] {
    return [
      ...new Set([
        ...this.membershipsByHostSessionId.keys(),
        ...handleKeys,
        ...creatingRootKeys,
        ...[...this.snapshotsByProjectId.values()].flatMap(snapshot =>
          snapshot.sessions.flatMap(session =>
            (session.mainPreparations ?? [])
              .filter(preparation => preparation.state !== 'committed' && preparation.retirement !== 'confirmed')
              .map(preparation => preparation.toHostSessionId),
          ),
        ),
      ]),
    ]
  }
}

/** One logical owner may have multiple independent native root responsibilities. */
export function carrierSessions(session: ProjectSession): ProjectSession[] {
  return (session.carriers ?? [{
    hostSessionId: session.hostSessionId,
    sourceLifecycle: session.sourceLifecycle,
    ownedLifecycle: session.ownedLifecycle,
  }]).map(carrier => ({
    ...session,
    archived: session.archived || hasPendingSourceDeletion(session) || ('closed' in carrier && carrier.closed !== undefined),
    hostSessionId: carrier.hostSessionId,
    sourceLifecycle: carrier.sourceLifecycle,
    ownedLifecycle: carrier.ownedLifecycle,
  }))
}

export function hasPendingSourceDeletion(session: ProjectSession): boolean {
  return (session.carriers ?? [session]).some(
    carrier => carrier.sourceLifecycle.kind === 'deleting' || carrier.sourceLifecycle.kind === 'partial',
  )
}
