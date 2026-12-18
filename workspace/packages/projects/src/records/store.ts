import { decodeOperation, decodeOperationCollection, type CommunicationOperation } from "../communication/records.ts";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { RootWriteScope } from "../shared/metadata-files.ts";
import type {
  BeginExecutionSourceDeletionResult, BindSessionCarrierInput, BindSessionInput, CloseSessionCarrierInput,
  CommitExecutionArchiveInput, ConfirmSessionCarrierHeaderInput, CreateProjectInput,
  ExecutionSourceDeletionInput, MainCarrierPreparation, MainPreparationInput,
  MainPreparationResult, MainPreparationSourceDeletionInput, Project, ProjectArchivedUpdateResult,
  ProjectCarrierMembership, ProjectHostOwnership, ProjectId, ProjectMembership, ProjectOwnedLifecycleEntry,
  ProjectPatch, ProjectPreparationDeletionGroup, ProjectRecordListener, ProjectSession, ProjectSessionCarrier,
  ProjectSessionId, ProjectSessionPatch, ProjectSessionRosterEntry, ProjectSessionSource,
  ProjectSessionSourceLifecycle, ProjectSessionUpdateResult, ProjectSnapshot, ProjectUpdateResult,
  RecordExecutionSourceDeletionInput, RecordMainPreparationSourceDeletionInput, RemoveSessionBindingOptions,
  RemovedSessionBinding, ReserveMainPreparationInput, RevisionOptions, SessionCleanupFailure,
} from "./records-types.ts";
import {
  DELETED_SOURCE_TITLE, RECORD_VERSION,
  assertAvailableSession, assertProjectAvailable, booleanValue, byCreatedAt, copyWorkspace,
  hasRevisionConflict, requiredText, safeIdentifier,
  type PersistedProjectRecord,
} from "./codecs-primitives.ts";
import {
  buildExecutionBeginDeletionLifecycle, buildExecutionCompleteDeletionLifecycle,
  buildExecutionRecordDeletionLifecycle, buildPreparationBeginDeletionLifecycle,
  buildPreparationCompleteDeletionLifecycle, buildPreparationRecordDeletionLifecycle,
  fileDeletionForBegin, imageDeletionForBegin, ownedDeletionForBegin,
  parseCleanupFailure, requireDeletionInProgress, sameOwnedLifecycleHeader,
} from "./codecs-deletion.ts";
import {
  appendSession, applyProjectArchiveLifecycles, applyProjectBeginDeletion, applyProjectCompleteDeletion,
  applyProjectPatch, applySessionPatch, archiveCarriers, carrierHeader, carrierMembership,
  copyCarrier, copyMembership, copyProject, copySession, copySessionSource,
  currentCarrier, findMembership, findRecord, hasClaimedHost, isRemovableEmptyProject,
  lifecycleSessions, membershipsFromRecords, operationalSessions, ownedMemberIds, parseCarrierClosed,
  projectCurrentCarrier, recordSnapshot, removeSession, requireCarrier,
  requireDeletionSession, requireSession, retainedSources, sameSessionRoster, sessionCarriers,
  touchProject, validateCurrentConsistency, validateOwnedRecordClaims,
  withDeletionSession, withOwnedLifecycleSession, withProject, withSession,
} from "./codecs-record.ts";
import { ProjectStoreIO, type LifecycleStoreCommit, type MetadataSettlementWriter } from "./store-io.ts";

/** A stale full operation cannot replace facts already advanced by another writer. */
export class CommunicationOperationConflictError extends Error {
  readonly code = "COMMUNICATION_OPERATION_CONFLICT";
  constructor(readonly current: CommunicationOperation) {
    super("Communication operation changed before this update; current facts were retained.");
    this.name = "CommunicationOperationConflictError";
  }
}

/**
 * 当前 Projects 记录的唯一保存入口。
 *
 * 旧业务台账仍留在私有 JSON 封套中。当前投影和写入只处理项目、会话归属和
 * Delivery 回执，因此一次合法更新不会重建或归一化历史对象。
 */
export class ProjectStore {
  readonly #io: ProjectStoreIO;

  constructor(
    rootDirectory: string,
    observerFailure: (error: unknown) => void = error => {
      console.warn("ProjectStore display observer failed after committed source publication", error);
    },
  ) {
    this.#io = new ProjectStoreIO(rootDirectory, observerFailure);
  }

  async init(): Promise<void> {
    await this.#io.enqueue(async () => {
      await this.#io.ensureRootDirectory();
    });
  }

  async listProjects(): Promise<Project[]> {
    return this.#io.enqueue(async () => {
      const records = await this.#io.readAllRecords();
      return records
        .filter((record) => record.project.sourceLifecycle?.kind !== "deleted")
        .map((record) => copyProject(record.project))
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    });
  }

  /** Resilient project list: isolates corrupt project records while returning healthy projects. */
  async listProjectsResilient(): Promise<{
    readonly projects: Project[];
    readonly corrupted: readonly { readonly projectId: string; readonly path: string; readonly error: string }[];
  }> {
    return this.#io.enqueue(async () => {
      const { records, corrupted } = await this.#io.readAllRecordsResilient();
      const projects = records
        .filter((record) => record.project.sourceLifecycle?.kind !== "deleted")
        .map((record) => copyProject(record.project))
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
      return { projects, corrupted };
    });
  }

  /**
   * Read healthy catalog records for cross-project uniqueness validation during a
   * mutation on `projectId`, isolating unrelated corrupt sibling records while
   * always failing closed if `projectId` itself is corrupt, duplicate, or missing.
   */
  async #readRecordsForProjectMutation(projectId: ProjectId): Promise<PersistedProjectRecord[]> {
    const { records, corrupted } = await this.#io.readAllRecordsResilient();
    const target = findRecord(records, projectId);
    if (target === undefined) {
      const targetCorrupted = corrupted.find(item => item.projectId === projectId);
      await this.#io.requireProjectRecord(projectId);
      if (targetCorrupted !== undefined) throw new Error(targetCorrupted.error);
    }
    return records;
  }

  /** 失效来源加载独立于普通列表；terminal也必须在Host ready前发布。 */
  async listRetainedSnapshots(): Promise<ProjectSnapshot[]> {
    return this.#io.enqueue(async () => (await this.#io.readAllRecords()).map(recordSnapshot));
  }

  /** Resilient snapshot load: isolates corrupt project records so healthy projects still boot. */
  async listRetainedSnapshotsResilient(): Promise<{
    readonly snapshots: ProjectSnapshot[];
    readonly corrupted: readonly { readonly projectId: string; readonly path: string; readonly error: string }[];
  }> {
    return this.#io.enqueue(async () => {
      const { records, corrupted } = await this.#io.readAllRecordsResilient();
      return { snapshots: records.map(recordSnapshot), corrupted };
    });
  }

  async getProject(projectId: ProjectId): Promise<Project | undefined> {
    return this.#io.enqueue(async () => {
      const record = (await this.#io.readProjectRecord(projectId))?.record;
      return record === undefined ? undefined : copyProject(record.project);
    });
  }

  /** 同次完整快照；仅项目目录确实不存在时返回 undefined，损坏记录仍拒绝。 */
  async findSnapshot(projectId: ProjectId): Promise<ProjectSnapshot | undefined> {
    return this.#io.enqueue(async () => {
      const record = (await this.#io.readProjectRecord(projectId))?.record;
      return record === undefined ? undefined : recordSnapshot(record);
    });
  }

  /** 返回当前项目、会话和 Delivery 的同一次读取快照。 */
  async getSnapshot(projectId: ProjectId): Promise<ProjectSnapshot> {
    return this.#io.enqueue(async () => recordSnapshot(await this.#io.requireProjectRecord(projectId)));
  }

  /** 创建最小 v7 项目封套，不写入旧业务台账字段。 */
  async createProject(input: CreateProjectInput, options: {
    readonly prepareDirectory?: (projectId: string, directory: string) => Promise<void>;
  } = {}): Promise<Project> {
    return this.#io.mutate(async () => {
      await this.#io.ensureRootDirectory();
      const id = safeIdentifier(input.id ?? randomUUID(), "project id");
      const now = new Date().toISOString();
      const project: Project = {
        id,
        name: requiredText(input.name, "project name"),
        archived: false,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      if (input.workspace !== undefined) project.workspace = copyWorkspace(input.workspace);

      const record: PersistedProjectRecord = {
        version: RECORD_VERSION,
        project,
        sessions: [],
      };
      await this.#io.createProjectRecord(record, options.prepareDirectory);
      this.#io.publishCommitted(record);
      return copyProject(project);
    });
  }

  async updateProject(
    projectId: ProjectId,
    patch: ProjectPatch,
    options: RevisionOptions = {},
  ): Promise<ProjectUpdateResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      assertProjectAvailable(record.project);
      if (hasRevisionConflict(record.project.revision, options)) {
        return { kind: "conflict", project: copyProject(record.project) };
      }
      const project = applyProjectPatch(record.project, patch);
      const next = withProject(record, project);
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next);
      return { kind: "updated", project: copyProject(project) };
    });
  }

  /**
   * 项目归档位的唯一写入口。比较与保存共用 Store serial slot，避免异步
   * 生命周期准备期间漏掉新增、换绑或已单独归档的会话。
   */
  async setProjectArchived(
    projectId: ProjectId,
    archived: boolean,
    expectedRoster: readonly ProjectSessionRosterEntry[],
    ownedLifecycles?: readonly ProjectOwnedLifecycleEntry[],
    committed?: (commit: LifecycleStoreCommit) => void,
  ): Promise<ProjectArchivedUpdateResult> {
    return this.#io.mutate(async () => {
      const records = ownedLifecycles === undefined
        ? [await this.#io.requireProjectRecord(projectId)] : await this.#readRecordsForProjectMutation(projectId);
      const record = findRecord(records, projectId);
      if (record === undefined) throw new Error("Project not found: " + projectId);
      assertProjectAvailable(record.project);
      if (!sameSessionRoster(lifecycleSessions(record), expectedRoster)) {
        return { kind: "conflict", snapshot: recordSnapshot(record) };
      }
      let next = record;
      if (ownedLifecycles !== undefined) {
        next = applyProjectArchiveLifecycles(record, archived, ownedLifecycles, new Date().toISOString());
        validateOwnedRecordClaims(records, next);
      }
      if (record.project.archived === archived && ownedLifecycles === undefined) {
        return { kind: "unchanged", snapshot: recordSnapshot(record) };
      }
      const project = {
        ...record.project,
        archived: booleanValue(archived, "project archived"),
        revision: record.project.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      next = withProject(next, project);
      await this.#io.writeProjectRecord(next);
      // 本次真实rename已完成；只把原动作的source交接责任交回，不补造已停事实。
      const publication = this.#io.lifecyclePublication(next, committed);
      this.#io.publishCommitted(next, publication);
      return { kind: "updated", snapshot: recordSnapshot(next) };
    });
  }

  async listSessions(projectId: ProjectId): Promise<ProjectSession[]> {
    return this.#io.enqueue(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      return record.sessions
        .map(copySession)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    });
  }

  async getSession(
    projectId: ProjectId,
    sessionId: ProjectSessionId,
  ): Promise<ProjectSession | undefined> {
    return this.#io.enqueue(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      const session = record.sessions.find((candidate) => candidate.id === sessionId);
      return session === undefined ? undefined : copySession(session);
    });
  }

  /**
   * 持久化预分配的 host session id。一个 host session 只能属于一个项目，
   * 一个项目也只能各有一个 main 与 memory 会话。
   */
  async bindSession(projectId: ProjectId, input: BindSessionInput): Promise<ProjectSession> {
    return this.#io.mutate(async () => {
      const records = await this.#readRecordsForProjectMutation(projectId);
      const record = findRecord(records, projectId);
      if (record === undefined) throw new Error("Project not found: " + projectId);
      assertProjectAvailable(record.project);
      if (record.project.archived) {
        throw new Error("Cannot bind a session to an archived project: " + projectId);
      }

      const hostSessionId = requiredText(input.hostSessionId, "host session id");
      if (hasClaimedHost(records, hostSessionId)) {
        throw new Error("Host session is already bound: " + hostSessionId);
      }
      if (records.some((record) => record.sessions.some((session) => ownedMemberIds(session).includes(hostSessionId)))) {
        throw new Error("Host session is an owned unavailable source: " + hostSessionId);
      }
      const existingMembership = findMembership(records, hostSessionId);
      if (existingMembership !== undefined) {
        throw new Error(
          "Host session is already bound to "
          + existingMembership.project.id
          + "/"
          + existingMembership.session.id,
        );
      }
      const id = safeIdentifier(input.id ?? randomUUID(), "project session id");
      if (record.sessions.some((session) => session.id === id)) {
        throw new Error("Project session already exists: " + projectId + "/" + id);
      }
      if (input.role === "main" && record.project.mainSessionId !== undefined) {
        throw new Error("Project already has a main session: " + projectId);
      }
      if (input.role === "memory" && record.sessions.some((session) => session.role === "memory")) {
        throw new Error("Project already has a memory session: " + projectId);
      }
      if (input.role === "session-manager" && record.sessions.some(session => session.role === "session-manager")) throw new Error("Project already has a session manager");
      if (input.role !== "main" && input.role !== "execution" && input.role !== "memory" && input.role !== "session-manager") {
        throw new Error("Unsupported project session role: " + String(input.role));
      }

      const now = new Date().toISOString();
      const header = input.header === undefined ? undefined : carrierHeader(input.header, hostSessionId);
      const session: ProjectSession = {
        id,
        projectId: record.project.id,
        hostSessionId,
        role: input.role,
        sourceLifecycle: { kind: "available" },
        title: requiredText(input.title, "project session title"),
        archived: false,
        revision: 1,
        createdAt: now,
        updatedAt: now,
        carriers: [{ sequence: 1, hostSessionId, isCurrent: true, boundAt: now,
          sourceLifecycle: { kind: "available" }, ...(header === undefined ? {} : { header }) }],
      };
      const project = touchProject(record.project, now);
      if (session.role === "main") project.mainSessionId = session.id;
      const next = appendSession(withProject(record, project), session);
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next);
      return copySession(session);
    });
  }

  async listSessionCarriers(projectId: ProjectId, sessionId: ProjectSessionId): Promise<readonly ProjectSessionCarrier[]> {
    return this.#io.enqueue(async () => sessionCarriers(requireSession(await this.#io.requireProjectRecord(projectId), sessionId)).map(copyCarrier));
  }

  async listProjectCarriers(projectId: ProjectId): Promise<readonly ProjectCarrierMembership[]> {
    return this.#io.enqueue(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      return record.sessions.flatMap(session => sessionCarriers(session).map(carrier => carrierMembership(record.project, session, carrier)));
    });
  }

  async findCarrierByHostSessionId(hostSessionId: string): Promise<ProjectCarrierMembership | undefined> {
    return this.#io.enqueue(async () => {
      for (const record of await this.#io.readAllRecords()) for (const session of record.sessions) {
        const carrier = sessionCarriers(session).find(row => row.hostSessionId === hostSessionId);
        if (carrier !== undefined) return carrierMembership(record.project, session, carrier);
      }
      return undefined;
    });
  }

  /** 只解析指定运行入口；归档等暂时资格仍由原生命周期 owner 裁决。 */
  async resolveCurrentCarrier(projectId: ProjectId, sessionId: ProjectSessionId): Promise<ProjectSessionCarrier | undefined> {
    return this.#io.enqueue(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      if (record.project.sourceLifecycle !== undefined) return undefined;
      const session = requireSession(record, sessionId), carrier = currentCarrier(session);
      return carrier.sourceLifecycle.kind !== "available" || carrier.closed !== undefined ? undefined : copyCarrier(carrier);
    });
  }

  /** 追加与全库唯一性检查在同一 Store 串行更新中完成，不关闭旧段的未完调用。 */
  async bindSessionCarrier(input: BindSessionCarrierInput): Promise<ProjectSessionUpdateResult> {
    return this.#io.mutate(async () => {
      const records = await this.#readRecordsForProjectMutation(input.projectId), record = findRecord(records, input.projectId);
      if (record === undefined) throw new Error("Project not found: " + input.projectId);
      assertProjectAvailable(record.project);
      const current = requireSession(record, input.sessionId);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      if (record.project.archived || current.archived) throw new Error("Cannot bind a carrier to an archived session");
      assertAvailableSession(current);
      const hostSessionId = requiredText(input.hostSessionId, "carrier host session id");
      if (hasClaimedHost(records, hostSessionId)) throw new Error("Host session is already claimed: " + hostSessionId);
      const header = input.header === undefined ? undefined : carrierHeader(input.header, hostSessionId);
      const now = new Date().toISOString(), carriers = sessionCarriers(current);
      const session = projectCurrentCarrier({ ...current, revision: current.revision + 1, updatedAt: now,
        carriers: [...carriers.map(carrier => ({ ...carrier, isCurrent: false })),
          { sequence: carriers.length + 1, hostSessionId, isCurrent: true,
            boundAt: input.boundAt === undefined ? now : requiredText(input.boundAt, "carrier boundAt"),
            sourceLifecycle: { kind: "available" }, ...(header === undefined ? {} : { header }) }] });
      const next = withSession(record, session);
      validateOwnedRecordClaims(records, next);
      await this.#io.writeProjectRecord(next); this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session) };
    });
  }

  /** Resolve persisted ownership without promoting a preparation to a work membership. */
  async resolveHostOwnership(hostSessionId: string, owner?: { readonly projectId: string; readonly logicalSessionId?: string }): Promise<ProjectHostOwnership | undefined> {
    return this.#io.enqueue(async () => {
      const scoped = owner === undefined ? undefined : (await this.#io.readProjectRecord(owner.projectId))?.record;
      if (owner?.logicalSessionId !== undefined && scoped === undefined) throw new Error("PROJECT_SOURCE_IDENTITY_MISMATCH");
      const records = owner === undefined ? (await this.#io.readAllRecordsResilient()).records : scoped === undefined ? [] : [scoped];
      for (const record of records) for (const session of record.sessions) {
        const carrier = sessionCarriers(session).find(row => row.hostSessionId === hostSessionId);
        if (carrier !== undefined) {
          if (owner?.logicalSessionId !== undefined && session.id !== owner.logicalSessionId) throw new Error("PROJECT_SOURCE_IDENTITY_MISMATCH");
          return { kind: carrier.isCurrent ? "current" : "historical", project: copyProject(record.project), session: copySession(session), carrier: copyCarrier(carrier) };
        }
        const preparation = session.mainPreparations?.find(row => row.toHostSessionId === hostSessionId && row.state !== "committed");
        if (preparation !== undefined) {
          if (owner?.logicalSessionId !== undefined && session.id !== owner.logicalSessionId) throw new Error("PROJECT_SOURCE_IDENTITY_MISMATCH");
          return { kind: "preparation", project: copyProject(record.project), session: copySession(session), preparation: structuredClone(preparation) };
        }
      }
      return undefined;
    });
  }

  /** Reserve the exact new root before native creation starts. */
  async reserveMainPreparation(input: ReserveMainPreparationInput): Promise<MainPreparationResult> {
    return this.#io.mutate(async () => {
      const records = await this.#readRecordsForProjectMutation(input.projectId), record = findRecord(records, input.projectId);
      if (record === undefined) throw new Error("Project not found: " + input.projectId);
      assertProjectAvailable(record.project);
      const current = requireSession(record, input.sessionId), from = currentCarrier(current);
      assertAvailableSession(current);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      if (current.role !== "main" || current.archived || record.project.archived || from.closed !== undefined
        || from.header === undefined || !sameOwnedLifecycleHeader(from.header, input.fromHeader)) throw new Error("Main preparation requires the exact available current header");
      if ((current.mainPreparations ?? []).some(row => row.attemptId === input.attemptId)) throw new Error("Main attempt already exists");
      const now = new Date().toISOString(), preparation: MainCarrierPreparation = { attemptId: requiredText(input.attemptId, "attempt id"),
        fromHeader: carrierHeader(input.fromHeader, current.hostSessionId), toHostSessionId: requiredText(input.toHostSessionId, "prepared host id"),
        state: "unpublished", createdAt: now, updatedAt: now };
      const session = { ...current, revision: current.revision + 1, updatedAt: now, mainPreparations: [...(current.mainPreparations ?? []), preparation] };
      const next = withSession(record, session);
      validateOwnedRecordClaims(records, next); await this.#io.writeProjectRecord(next); this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session), preparation: structuredClone(preparation) };
    });
  }

  /** Discard only a never-materialized, already abandoned technical reservation. */
  async discardAbsentMainPreparation(input: MainPreparationInput, proof: { readonly id: string; assertCurrent(): void }): Promise<ProjectSessionUpdateResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId), current = requireSession(record, input.sessionId);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      const preparation = current.mainPreparations?.find(row => row.attemptId === input.attemptId);
      if (preparation === undefined || preparation.toHostSessionId !== proof.id || preparation.state !== "abandoned"
        || preparation.retirement !== "confirmed" || preparation.toHeader !== undefined || preparation.sourceLifecycle !== undefined) {
        throw new Error("Only the exact confirmed absent abandoned preparation can be discarded");
      }
      proof.assertCurrent();
      const remaining = current.mainPreparations!.filter(row => row.attemptId !== input.attemptId);
      const session = { ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(), mainPreparations: remaining };
      const next = withSession(record, session);
      await this.#io.writeProjectRecord(next, () => proof.assertCurrent());
      this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session) };
    });
  }

  /** Confirm the header minted by the real create, consuming only this attempt's receipt revision. */
  async confirmPreparedHeader(input: MainPreparationInput & { readonly header: import("@deepseek-ai/dsh-session").SessionHeader }): Promise<MainPreparationResult> {
    return this.#updateMainPreparation(input, preparation => {
      if (preparation.state !== "unpublished" || preparation.sourceLifecycle !== undefined) throw new Error("Preparation is already settled or deleting");
      const header = carrierHeader(input.header, preparation.toHostSessionId);
      if (preparation.toHeader !== undefined && !sameOwnedLifecycleHeader(preparation.toHeader, header)) throw new Error("Prepared creation identity changed");
      return { ...preparation, toHeader: header, updatedAt: new Date().toISOString() };
    });
  }

  /** Keep failed ownership until the actual native close is confirmed. */
  async abandonMainPreparation(input: MainPreparationInput & { readonly retirementConfirmed: boolean }): Promise<MainPreparationResult> {
    return this.#updateMainPreparation(input, preparation => {
      if (preparation.state === "committed" || preparation.sourceLifecycle !== undefined) throw new Error("Committed or deleting preparation cannot be abandoned");
      return { ...preparation, state: "abandoned", updatedAt: new Date().toISOString(), ...(input.retirementConfirmed ? { retirement: "confirmed" as const } : {}) };
    });
  }

  async #updateMainPreparation(input: MainPreparationInput, change: (preparation: MainCarrierPreparation) => MainCarrierPreparation): Promise<MainPreparationResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId), current = requireSession(record, input.sessionId);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      const previous = current.mainPreparations?.find(row => row.attemptId === input.attemptId);
      if (previous === undefined) throw new Error("Main preparation does not exist");
      const preparation = change(previous), session = { ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(),
        mainPreparations: current.mainPreparations!.map(row => row.attemptId === input.attemptId ? preparation : row) };
      const next = withSession(record, session);
      validateOwnedRecordClaims(await this.#readRecordsForProjectMutation(input.projectId), next); await this.#io.writeProjectRecord(next); this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session), preparation: structuredClone(preparation) };
    });
  }

  /** The single durable commit retires old, publishes new and commits its preparation together. */
  async publishMainCarrier(input: MainPreparationInput & { readonly expectedOldHeader: import("@deepseek-ai/dsh-session").SessionHeader; readonly preparedHeader: import("@deepseek-ai/dsh-session").SessionHeader; readonly assertValid?: () => void }): Promise<MainPreparationResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId), current = requireSession(record, input.sessionId);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      assertProjectAvailable(record.project); assertAvailableSession(current);
      const previous = current.mainPreparations?.find(row => row.attemptId === input.attemptId), from = currentCarrier(current);
      if (current.role !== "main" || current.archived || record.project.archived || from.closed !== undefined || previous?.state !== "unpublished"
        || previous?.sourceLifecycle !== undefined || from.header === undefined || !sameOwnedLifecycleHeader(from.header, input.expectedOldHeader)
        || !sameOwnedLifecycleHeader(previous.fromHeader, input.expectedOldHeader) || previous.toHeader === undefined
        || !sameOwnedLifecycleHeader(previous.toHeader, input.preparedHeader)) throw new Error("Main publication requires exact prepared and current creation identities");
      const now = new Date().toISOString(), preparation: MainCarrierPreparation = { ...previous, state: "committed", updatedAt: now };
      const carriers = sessionCarriers(current), session = projectCurrentCarrier({ ...current, revision: current.revision + 1, updatedAt: now,
        mainPreparations: current.mainPreparations!.map(row => row.attemptId === input.attemptId ? preparation : row),
        carriers: [...carriers.map(row => row.isCurrent ? { ...row, isCurrent: false, closed: { confirmedAt: now, reason: "retired" as const } } : row),
          { sequence: carriers.length + 1, hostSessionId: previous.toHostSessionId, header: previous.toHeader, isCurrent: true, boundAt: now, sourceLifecycle: { kind: "available" } }] });
      const next = withSession(record, session);
      validateOwnedRecordClaims(await this.#readRecordsForProjectMutation(input.projectId), next); await this.#io.writeProjectRecord(next, input.assertValid); this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session), preparation: structuredClone(preparation) };
    });
  }

  async confirmSessionCarrierHeader(input: ConfirmSessionCarrierHeaderInput): Promise<ProjectSessionUpdateResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId), current = requireSession(record, input.sessionId);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      const carrier = requireCarrier(current, input.hostSessionId), header = carrierHeader(input.header, input.hostSessionId);
      if (carrier.header !== undefined && !sameOwnedLifecycleHeader(carrier.header, header)) throw new Error("Carrier creation identity cannot change");
      const session = projectCurrentCarrier({ ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(),
        carriers: sessionCarriers(current).map(row => row.hostSessionId === input.hostSessionId ? { ...row, header } : row) });
      const next = withSession(record, session);
      validateCurrentConsistency(next);
      await this.#io.writeProjectRecord(next); this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session) };
    });
  }

  async closeSessionCarrier(input: CloseSessionCarrierInput): Promise<ProjectSessionUpdateResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId), current = requireSession(record, input.sessionId);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      const carrier = requireCarrier(current, input.hostSessionId);
      const closed = parseCarrierClosed({ confirmedAt: input.confirmedAt, reason: input.reason });
      if (carrier.closed !== undefined && JSON.stringify(carrier.closed) !== JSON.stringify(closed)) throw new Error("Carrier confirmed ending cannot change");
      const session = projectCurrentCarrier({ ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(),
        carriers: sessionCarriers(current).map(row => row.hostSessionId === input.hostSessionId ? { ...row, closed } : row) });
      const next = withSession(record, session);
      await this.#io.writeProjectRecord(next); this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session) };
    });
  }

  async updateSession(
    projectId: ProjectId,
    sessionId: ProjectSessionId,
    patch: ProjectSessionPatch,
    options: RevisionOptions = {},
    committed?: (commit: LifecycleStoreCommit) => void,
  ): Promise<ProjectSessionUpdateResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      assertProjectAvailable(record.project);
      const index = record.sessions.findIndex((session) => session.id === sessionId);
      if (index < 0) throw new Error("Project session not found: " + projectId + "/" + sessionId);
      const current = record.sessions[index];
      if (current === undefined) throw new Error("Project session not found: " + projectId + "/" + sessionId);
      assertAvailableSession(current);
      if (hasRevisionConflict(current.revision, options)) {
        return { kind: "conflict", session: copySession(current) };
      }
      const session = applySessionPatch(current, patch);
      const next = withSession(record, session);
      await this.#io.writeProjectRecord(next);
      // 本次真实rename已完成；只把原动作的source交接责任交回，不补造已停事实。
      const publication = this.#io.lifecyclePublication(next, committed);
      this.#io.publishCommitted(next, publication);
      return { kind: "updated", session: copySession(session) };
    });
  }

  /** 先核同一 execution 的 CAS，再提交原生标题；回调只持有已取得的标题 owner，不得回读 Store。 */
  async renameExecutionSession(
    input: { readonly projectId: string; readonly sessionId: string; readonly hostSessionId: string; readonly expectedRevision: number },
    saveNativeTitle: () => Promise<string>,
  ): Promise<ProjectSessionUpdateResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId);
      assertProjectAvailable(record.project);
      const current = record.sessions.find(session => session.id === input.sessionId);
      if (current === undefined || current.role !== "execution" || current.hostSessionId !== input.hostSessionId) {
        throw new Error("改名目标不是本项目的原执行会话。");
      }
      assertAvailableSession(current);
      if (hasRevisionConflict(current.revision, input)) return { kind: "conflict", session: copySession(current) };
      const title = await saveNativeTitle();
      const session = applySessionPatch(current, { title });
      const next = withSession(record, session);
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session) };
    });
  }

  /** 单 execution 的停止确认与唯一 archive 位在同一 revision CAS 内保存。 */
  async commitExecutionArchive(input: CommitExecutionArchiveInput): Promise<ProjectSessionUpdateResult> {
    return this.#io.mutate(async () => {
      const records = await this.#readRecordsForProjectMutation(input.projectId);
      const record = findRecord(records, input.projectId);
      if (record === undefined) throw new Error("Project not found: " + input.projectId);
      const current = record.sessions.find((session) => session.id === input.sessionId);
      if (current === undefined) throw new Error("Project session not found: " + input.projectId + "/" + input.sessionId);
      assertAvailableSession(current);
      if (current.role !== "execution") throw new Error("Execution archive requires an execution session");
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      if ((input.ownedLifecycle === undefined) === (input.carrierLifecycles === undefined)) throw new Error("Archive requires exactly one complete carrier proof set");
      if (input.ownedLifecycle !== undefined && sessionCarriers(current).length !== 1) throw new Error("Multi-carrier archive requires all carrier lifecycles");
      const proofs = input.carrierLifecycles ?? [{ hostSessionId: current.hostSessionId, ownedLifecycle: input.ownedLifecycle! }];
      const session = { ...archiveCarriers(current, proofs), archived: true,
        revision: current.revision + 1, updatedAt: new Date().toISOString() };
      const next = withOwnedLifecycleSession(record, session);
      validateOwnedRecordClaims(records, next);
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session) };
    });
  }

  /** 已停稳的全roster和既有source分组由同一Store一次接管。 */
  async beginProjectSourceDeletion(input: { projectId: string; expectedRevision: number; sessions: readonly ProjectSession[]; preparations?: readonly ProjectPreparationDeletionGroup[] },
    committed?: (commit: LifecycleStoreCommit) => void): Promise<ProjectSnapshot> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId);
      assertProjectAvailable(record.project);
      const next = applyProjectBeginDeletion(record, input, new Date().toISOString());
      validateOwnedRecordClaims(await this.#readRecordsForProjectMutation(input.projectId), next);
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next, this.#io.lifecyclePublication(next, committed));
      return recordSnapshot(next);
    });
  }

  async confirmDeletionSources(projectId: string): Promise<ProjectSnapshot> {
    return this.#io.enqueue(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      this.#io.publish(record);
      return recordSnapshot(record);
    });
  }

  async recordProjectSourceDeletion(projectId: string, failure?: SessionCleanupFailure, projectFiles?: "removed" | "already-absent"): Promise<ProjectSnapshot> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(projectId), prior = record.project.sourceLifecycle;
      if (prior === undefined || prior.kind === "deleted") throw new Error("Project deletion is not in progress");
      const now = new Date().toISOString();
      const project: Project = { ...record.project, revision: record.project.revision + 1, updatedAt: now, sourceLifecycle: {
        kind: failure === undefined ? "deleting" : "partial", requestedAt: prior.requestedAt, updatedAt: now,
        progress: { ...prior.progress, ...(projectFiles === undefined ? {} : { projectFiles }) }, ...(failure === undefined ? {} : { failure: parseCleanupFailure(failure) }) } };
      const next = withProject(record, project);
      await this.#io.writeProjectRecord(next); this.#io.publishCommitted(next); return recordSnapshot(next);
    });
  }

  async completeProjectSourceDeletion(projectId: string, committed?: (commit: LifecycleStoreCommit) => void): Promise<ProjectSnapshot> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      if (record.project.sourceLifecycle?.kind === "deleted") return recordSnapshot(record);
      const next = applyProjectCompleteDeletion(record, projectId, new Date().toISOString());
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next, this.#io.lifecyclePublication(next, committed));
      return recordSnapshot(next);
    });
  }

  async beginExecutionSourceDeletion(
    input: ExecutionSourceDeletionInput,
    committed?: (commit: LifecycleStoreCommit) => void,
  ): Promise<BeginExecutionSourceDeletionResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId);
      const current = requireDeletionSession(record, input);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      const lifecycle = current.sourceLifecycle;
      if (lifecycle.kind === "deleted") return { kind: "already-deleted", session: copySession(current) };
      if (lifecycle.kind === "deleting") {
        fileDeletionForBegin(lifecycle, input.fileDeletion);
        imageDeletionForBegin(lifecycle, input.imageDeletion);
        ownedDeletionForBegin(current, input.ownedDeletion);
        return { kind: "already-deleting", session: copySession(current) };
      }
      const now = new Date().toISOString();
      const session: ProjectSession = {
        ...current, revision: current.revision + 1, updatedAt: now,
        sourceLifecycle: buildExecutionBeginDeletionLifecycle(current, lifecycle, input, now),
      };
      const next = withDeletionSession(record, session);
      validateOwnedRecordClaims(await this.#readRecordsForProjectMutation(input.projectId), next);
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next, this.#io.lifecyclePublication(next, committed));
      return { kind: "started", session: copySession(session) };
    });
  }

  async recordExecutionSourceDeletion(
    input: RecordExecutionSourceDeletionInput,
  ): Promise<ProjectSessionUpdateResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId);
      const current = requireDeletionSession(record, input);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      const lifecycle = requireDeletionInProgress(current);
      const now = new Date().toISOString();
      const session: ProjectSession = {
        ...current, revision: current.revision + 1, updatedAt: now,
        sourceLifecycle: buildExecutionRecordDeletionLifecycle(lifecycle, input, now),
      };
      const next = withDeletionSession(record, session);
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next);
      return { kind: "updated", session: copySession(session) };
    });
  }

  async completeExecutionSourceDeletion(
    input: ExecutionSourceDeletionInput,
    committed?: (commit: LifecycleStoreCommit) => void,
  ): Promise<ProjectSessionUpdateResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId);
      const current = requireDeletionSession(record, input);
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      const lifecycle = requireDeletionInProgress(current);
      const now = new Date().toISOString();
      const sourceLifecycle = buildExecutionCompleteDeletionLifecycle(lifecycle, input, now);
      const allDeleted = sessionCarriers(current).every(carrier => carrier.hostSessionId === current.hostSessionId || carrier.sourceLifecycle.kind === "deleted");
      const session: ProjectSession = {
        ...current, title: allDeleted ? DELETED_SOURCE_TITLE : current.title,
        archived: allDeleted ? false : current.archived, revision: current.revision + 1, updatedAt: now,
        sourceLifecycle,
      };
      delete session.ownedLifecycle;
      const next = withDeletionSession(record, session);
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next, this.#io.lifecyclePublication(next, committed));
      return { kind: "updated", session: copySession(session) };
    });
  }

  /** Whole-project deletion updates a preparation without creating work membership. */
  async beginMainPreparationSourceDeletion(input: MainPreparationSourceDeletionInput, committed?: (commit: LifecycleStoreCommit) => void): Promise<MainPreparationResult> {
    return this.#updatePreparationDeletion(input, previous => {
      const life = previous.sourceLifecycle ?? { kind: "available" as const };
      if (life.kind === "deleted" || life.kind === "deleting") return previous;
      const now = new Date().toISOString();
      return { ...previous, updatedAt: now, sourceLifecycle: buildPreparationBeginDeletionLifecycle(life, input, now) };
    }, committed);
  }

  /** Persist only monotonic cleanup owner facts for this exact preparation. */
  async recordMainPreparationSourceDeletion(input: RecordMainPreparationSourceDeletionInput): Promise<MainPreparationResult> {
    return this.#updatePreparationDeletion(input, previous => {
      const life = previous.sourceLifecycle;
      if (life?.kind !== "deleting" && life?.kind !== "partial") throw new Error("Preparation deletion is not in progress");
      const now = new Date().toISOString();
      return { ...previous, updatedAt: now, sourceLifecycle: buildPreparationRecordDeletionLifecycle(life, input, now) };
    });
  }

  /** Confirm physical deletion only after every original cleanup owner completed. */
  async completeMainPreparationSourceDeletion(input: MainPreparationSourceDeletionInput, committed?: (commit: LifecycleStoreCommit) => void): Promise<MainPreparationResult> {
    return this.#updatePreparationDeletion(input, previous => {
      const life = previous.sourceLifecycle;
      if (life?.kind !== "deleting" && life?.kind !== "partial") throw new Error("Preparation deletion is not in progress");
      const now = new Date().toISOString();
      return { ...previous, updatedAt: now, sourceLifecycle: buildPreparationCompleteDeletionLifecycle(life, now) };
    }, committed);
  }

  async #updatePreparationDeletion(input: MainPreparationSourceDeletionInput, change: (preparation: MainCarrierPreparation) => MainCarrierPreparation, committed?: (commit: LifecycleStoreCommit) => void): Promise<MainPreparationResult> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(input.projectId), current = requireSession(record, input.sessionId);
      if (record.project.sourceLifecycle === undefined || record.project.sourceLifecycle.kind === "deleted") throw new Error("Preparation cleanup requires active whole-project deletion");
      if (current.revision !== input.expectedRevision) return { kind: "conflict", session: copySession(current) };
      const previous = current.mainPreparations?.find(row => row.attemptId === input.attemptId);
      if (previous === undefined || previous.state === "committed" || previous.toHostSessionId !== input.hostSessionId || previous.toHeader === undefined) throw new Error("Exact preparation cleanup identity is unavailable");
      const preparation = change(previous), session = { ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(), mainPreparations: current.mainPreparations!.map(row => row.attemptId === input.attemptId ? preparation : row) };
      const next = withSession(record, session);
      validateOwnedRecordClaims(await this.#readRecordsForProjectMutation(input.projectId), next); await this.#io.writeProjectRecord(next); this.#io.publishCommitted(next, committed === undefined ? undefined : this.#io.lifecyclePublication(next, committed));
      return { kind: "updated", session: copySession(session), preparation: structuredClone(preparation) };
    });
  }

  /** Independent versioned collection; commits share the actual Store serial/atomic boundary. */
  async listCommunicationOperations(projectId: ProjectId): Promise<readonly CommunicationOperation[]> {
    return this.#io.enqueue(async () => {
      const read = await this.#io.requireProjectRead(projectId);
      return (read.communications ?? read.record.communicationOperations ?? decodeOperationCollection(undefined)).operations;
    });
  }

  async registerCommunicationOperation(input: CommunicationOperation): Promise<{ readonly created: boolean; readonly operation: CommunicationOperation }> {
    const operation = decodeOperation(input);
    return this.#io.mutate(async () => {
      const read = await this.#io.requireProjectRead(operation.projectId), record = read.record;
      assertProjectAvailable(record.project);
      const collection = read.communications ?? record.communicationOperations ?? decodeOperationCollection(undefined);
      const prior = collection.operations.find(row => row.operationRef === operation.operationRef);
      if (prior !== undefined) return { created: false, operation: prior };
      const communicationOperations = decodeOperationCollection({ format: collection.format, operations: [...collection.operations, operation] });
      const next: PersistedProjectRecord = { ...record, communicationOperations };
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next);
      return { created: true, operation };
    });
  }

  async updateCommunicationOperation(input: CommunicationOperation, expectedPrevious?: CommunicationOperation): Promise<CommunicationOperation> {
    const operation = decodeOperation(input);
    return this.#io.mutate(async () => {
      const read = await this.#io.requireProjectRead(operation.projectId), record = read.record;
      const collection = read.communications ?? record.communicationOperations ?? decodeOperationCollection(undefined);
      const prior = collection.operations.find(row => row.operationRef === operation.operationRef);
      if (prior === undefined) throw new Error("Communication operation was not registered");
      if (expectedPrevious !== undefined && !isDeepStrictEqual(prior, decodeOperation(expectedPrevious))) throw new CommunicationOperationConflictError(prior);
      if (prior.argumentsDigest !== operation.argumentsDigest || JSON.stringify(prior.invocationSource) !== JSON.stringify(operation.invocationSource)
        || prior.projectId !== operation.projectId || prior.registeredAt !== operation.registeredAt
        || (prior.deliveryId !== undefined && (prior.deliveryId !== operation.deliveryId || prior.nativeMessageId !== operation.nativeMessageId || prior.snapshotDigest !== operation.snapshotDigest))
        || (prior.attemptedAt !== undefined && prior.attemptedAt !== operation.attemptedAt)) throw new Error("Communication immutable identity conflict");
      const communicationOperations = decodeOperationCollection({ format: collection.format, operations: collection.operations.map(row => row.operationRef === operation.operationRef ? operation : row) });
      const next: PersistedProjectRecord = { ...record, communicationOperations };
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next);
      return operation;
    });
  }

  /**
   * 仅供 Host 在确认真实 DSH 会话尚未创建时撤销新绑定。
   */
  async removeSessionBinding(
    projectId: ProjectId,
    sessionId: ProjectSessionId,
    options: RemoveSessionBindingOptions,
  ): Promise<RemovedSessionBinding> {
    return this.#io.mutate(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      assertProjectAvailable(record.project);
      const index = record.sessions.findIndex((session) => session.id === sessionId);
      if (index < 0) throw new Error("Project session not found: " + projectId + "/" + sessionId);
      const session = record.sessions[index];
      if (session === undefined) throw new Error("Project session not found: " + projectId + "/" + sessionId);
      assertAvailableSession(session);
      if (sessionCarriers(session).length !== 1) throw new Error("Cannot roll back a materialized multi-carrier binding");
      if (currentCarrier(session).header !== undefined) throw new Error("Cannot roll back a binding with confirmed native creation identity");
      if (session.hostSessionId !== options.expectedHostSessionId) {
        throw new Error("Host session id does not match binding: " + projectId + "/" + sessionId);
      }
      const now = new Date().toISOString();
      const project = touchProject(record.project, now);
      if (project.mainSessionId === session.id) delete project.mainSessionId;
      const next = removeSession(withProject(record, project), session.id);
      await this.#io.writeProjectRecord(next);
      this.#io.publishCommitted(next);
      return { project: copyProject(project), session: copySession(session) };
    });
  }

  /**
   * 只回滚未物化 Host 会话留下的最小 v5/v7 空项目；历史或未知字段一律保留。
   */
  async removeEmptyProject(
    projectId: ProjectId,
    expected: { expectedCreatedAt: string; expectedRevision: number },
  ): Promise<boolean> {
    return this.#io.mutate(async () => {
      const record = (await this.#io.readProjectRecord(projectId))?.record;
      if (record === undefined) return false;
      if (
        record.project.createdAt !== expected.expectedCreatedAt
        || record.project.revision !== expected.expectedRevision
        || !isRemovableEmptyProject(record)
      ) {
        return false;
      }
      return this.#io.removeEmptyProjectDirectory(projectId);
    });
  }

  async listMemberships(): Promise<ProjectMembership[]> {
    return this.listOperationalMemberships();
  }

  async findMembershipByHostSessionId(
    hostSessionId: string,
  ): Promise<ProjectMembership | undefined> {
    return this.findOperationalMembershipByHostSessionId(hostSessionId);
  }

  async listOperationalMemberships(): Promise<ProjectMembership[]> {
    return this.#io.enqueue(async () => membershipsFromRecords(await this.#io.readAllRecords()));
  }

  async findOperationalMembershipByHostSessionId(
    hostSessionId: string,
  ): Promise<ProjectMembership | undefined> {
    return this.#io.enqueue(async () => {
      const membership = findMembership(await this.#io.readAllRecords(), hostSessionId);
      return membership === undefined || membership.project.sourceLifecycle !== undefined
        || membership.session.sourceLifecycle.kind !== "available" || currentCarrier(membership.session).closed !== undefined
        ? undefined : copyMembership(membership);
    });
  }

  async listProjectLifecycleTargets(projectId: ProjectId): Promise<ProjectSession[]> {
    return this.#io.enqueue(async () => lifecycleSessions(await this.#io.requireProjectRecord(projectId))
      .map(copySession).sort(byCreatedAt));
  }

  async listDispatchTargets(projectId: ProjectId): Promise<ProjectSession[]> {
    return this.#io.enqueue(async () => operationalSessions(await this.#io.requireProjectRecord(projectId))
      .filter((session) => session.role === "main" || session.role === "execution")
      .map(copySession).sort(byCreatedAt));
  }

  async findDispatchTarget(
    projectId: ProjectId,
    sessionId: ProjectSessionId,
  ): Promise<ProjectSession | undefined> {
    return this.#io.enqueue(async () => {
      const record = await this.#io.requireProjectRecord(projectId);
      const session = operationalSessions(record).find((candidate) => candidate.id === sessionId
        && (candidate.role === "main" || candidate.role === "execution"));
      return session === undefined ? undefined : copySession(session);
    });
  }

  async listRetainedSessionSources(projectId?: ProjectId): Promise<ProjectSessionSource[]> {
    return this.#io.enqueue(async () => {
      const scoped = projectId === undefined ? undefined : (await this.#io.readProjectRecord(projectId))?.record;
      const records = projectId === undefined ? await this.#io.readAllRecords() : scoped === undefined ? [] : [scoped];
      return records.flatMap(retainedSources).sort(byCreatedAt);
    });
  }

  async findSessionSourceByHostSessionId(hostSessionId: string, owner?: { readonly projectId: string; readonly logicalSessionId?: string }): Promise<ProjectSessionSource | undefined> {
    return this.#io.enqueue(async () => {
      const scoped = owner === undefined ? undefined : (await this.#io.readProjectRecord(owner.projectId))?.record;
      if (owner?.logicalSessionId !== undefined && scoped === undefined) throw new Error("PROJECT_SOURCE_IDENTITY_MISMATCH");
      const records = owner === undefined ? (await this.#io.readAllRecordsResilient()).records : scoped === undefined ? [] : [scoped];
      for (const record of records) for (const session of record.sessions) {
        const carrier = sessionCarriers(session).find(row => row.hostSessionId === hostSessionId);
        if (carrier !== undefined) {
          if (owner?.logicalSessionId !== undefined && session.id !== owner.logicalSessionId) throw new Error("PROJECT_SOURCE_IDENTITY_MISMATCH");
          return { ...copySessionSource(session, carrier), ...(record.project.sourceLifecycle === undefined ? {} : { projectDeletion: true as const }) };
        }
      }
      return undefined;
    });
  }

  async listCatalogClaims(): Promise<string[]> {
    return this.#io.enqueue(async () => (await this.#io.readAllRecords())
      .flatMap((record) => record.sessions.flatMap((session) => sessionCarriers(session).map(carrier => carrier.hostSessionId))));
  }

  /** native 接纳投影必须在任何普通发布前同步替换；不可在回调中异步读取 Store。 */
  addSourceDispositionListener(listener: ProjectRecordListener): () => void {
    return this.#io.addSourceDispositionListener(listener);
  }

  subscribe(listener: ProjectRecordListener): () => void {
    return this.#io.subscribe(listener);
  }

  /** Internal final commit seam. The callback uses explicit Within methods, never a public mutation. */
  withMetadataWrite<T>(
    projectId: string,
    authorize: (fresh: ProjectSnapshot) => void,
    action: (scope: RootWriteScope, fresh: ProjectSnapshot) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.#io.withMetadataWrite(projectId, authorize, action, signal);
  }

  /**
   * Retain before ordinary admission closes. The caller publishes this capability
   * only after its prepare commits; it never admits a new business mutation.
   * Settlement still acquires the original root lock and authorizes fresh facts.
   */
  retainMetadataSettlement(projectId: string, authorize: (fresh: ProjectSnapshot) => void): MetadataSettlementWriter {
    return this.#io.retainMetadataSettlement(projectId, authorize);
  }

  /** Closing cancels pending acquisition only; an entered action still drains its original I/O. */
  cancelPendingWrites(reason?: unknown): void {
    this.#io.cancelPendingWrites(reason);
  }
}
