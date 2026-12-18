import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, rmdir, stat } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  DurableMutationError,
  durableMutationDetails,
  fileStatStamp,
  removeFileDurable,
  syncDirectory,
  withRootWriteLock,
  writeFileDurable,
  type RootWriteScope,
} from "../shared/metadata-files.ts";
import type { ProjectId, ProjectRecordListener, ProjectSnapshot } from "./records-types.ts";
import {
  RECORD_FILE_NAME,
  errorCode,
  safeIdentifier,
  type PersistedProjectRecord,
  type ProjectRecordRead,
} from "./codecs-primitives.ts";
import {
  ownedMemberIds,
  parseProjectRecord,
  recordSnapshot,
  recordToRaw,
  sessionCarriers,
} from "./codecs-record.ts";

/** 只属于本次真实提交的有限source发布责任，不持久化也不构成归档事实。 */
export interface LifecycleStoreCommit {
  readonly snapshot: ProjectSnapshot;
  confirmSource(): Promise<ProjectSnapshot>;
}

/** Internal one-shot lock authority for one already accepted owner's final settlement. */
export interface MetadataSettlementWriter {
  write<T>(action: (scope: RootWriteScope, fresh: ProjectSnapshot) => Promise<T>, signal?: AbortSignal): Promise<T>;
  release(): void;
}

export interface LifecyclePublication {
  readonly sources: readonly ProjectRecordListener[];
  readonly confirmed: Set<ProjectRecordListener>;
  displayed: boolean;
}

const READ_ALL_CONCURRENCY = 16;

const EMPTY_COMMUNICATIONS = Object.freeze({
  format: "projects-communication-operations/v1" as const,
  operations: Object.freeze([] as readonly never[]),
});

function recordFileStamp(value: BigIntStats): string {
  return fileStatStamp(value);
}

/** Only the parsed file boundary is shared; mutations build new record envelopes. */
function immutableRecordRead(read: ProjectRecordRead): ProjectRecordRead {
  const freeze = (value: unknown): void => {
    if (value === null || typeof value !== "object" || Object.isFrozen(value)) return;
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  };
  freeze(read);
  return read;
}

/**
 * Low-level persistence, locking, stat-stamp read caching, and listener
 * publication engine backing ProjectStore.
 */
export class ProjectStoreIO {
  readonly #rootDirectory: string;
  readonly #listeners = new Set<ProjectRecordListener>();
  readonly #sourceDispositionListeners = new Set<ProjectRecordListener>();
  readonly #observerFailure: (error: unknown) => void;
  #serial: Promise<void> = Promise.resolve();
  #rootDirEnsured = false;
  readonly #writeLifetime = new AbortController();
  readonly #recordReads = new Map<string, { readonly stamp: string; readonly read: ProjectRecordRead }>();

  constructor(rootDirectory: string, observerFailure: (error: unknown) => void) {
    this.#rootDirectory = rootDirectory;
    this.#observerFailure = observerFailure;
  }

  /** native 接纳投影必须在任何普通发布前同步替换；不可在回调中异步读取 Store。 */
  addSourceDispositionListener(listener: ProjectRecordListener): () => void {
    this.#sourceDispositionListeners.add(listener);
    return () => { this.#sourceDispositionListeners.delete(listener); };
  }

  subscribe(listener: ProjectRecordListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async ensureRootDirectory(): Promise<void> {
    if (this.#rootDirEnsured) return;
    await mkdir(this.#rootDirectory, { recursive: true });
    this.#rootDirEnsured = true;
  }

  projectDirectory(projectId: ProjectId): string {
    return join(this.#rootDirectory, safeIdentifier(projectId, "project id"));
  }

  recordPath(projectId: ProjectId): string {
    return join(this.projectDirectory(projectId), RECORD_FILE_NAME);
  }

  async readAllRecords(): Promise<PersistedProjectRecord[]> {
    await this.ensureRootDirectory();
    let entries;
    try {
      entries = await readdir(this.#rootDirectory, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        this.#rootDirEnsured = false;
        await this.ensureRootDirectory();
        entries = await readdir(this.#rootDirectory, { withFileTypes: true });
      } else {
        throw error;
      }
    }
    const projectIds = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => safeIdentifier(entry.name, "project id"))
      .sort();
    const records: PersistedProjectRecord[] = [];
    const present = new Set(projectIds);
    for (const id of this.#recordReads.keys()) if (!present.has(id)) this.#recordReads.delete(id);
    if (projectIds.length === 0) return records;
    const loaded = new Array<
      | { readonly ok: true; readonly record: PersistedProjectRecord }
      | { readonly ok: false; readonly error: unknown }
    >(projectIds.length);
    let cursor = 0;
    const workerCount = Math.min(READ_ALL_CONCURRENCY, projectIds.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      for (;;) {
        const index = cursor++;
        if (index >= projectIds.length) return;
        try {
          loaded[index] = { ok: true, record: await this.requireProjectRecord(projectIds[index]!) };
        } catch (error) {
          loaded[index] = { ok: false, error };
        }
      }
    }));
    const hostSessionIds = new Set<string>();
    for (let index = 0; index < loaded.length; index++) {
      const item = loaded[index]!;
      if (!item.ok) throw item.error;
      const record = item.record;
      for (const session of record.sessions) {
        for (const carrier of sessionCarriers(session)) {
          if (hostSessionIds.has(carrier.hostSessionId)) {
            throw new Error("Duplicate host session binding in local records: " + carrier.hostSessionId);
          }
          hostSessionIds.add(carrier.hostSessionId);
        }
      }
      for (const session of record.sessions) {
        for (const memberId of ownedMemberIds(session)) {
          if (hostSessionIds.has(memberId)) throw new Error("Duplicate owned source identity in local records: " + memberId);
          hostSessionIds.add(memberId);
        }
      }
      records.push(record);
    }
    return records;
  }

  /**
   * Resilient full-catalog read: isolates corrupt/missing/duplicate project records
   * instead of failing the entire catalog, so healthy projects can still initialize.
   */
  async readAllRecordsResilient(): Promise<{
    records: PersistedProjectRecord[];
    corrupted: readonly { projectId: string; path: string; error: string }[];
  }> {
    await this.ensureRootDirectory();
    let entries;
    try {
      entries = await readdir(this.#rootDirectory, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        this.#rootDirEnsured = false;
        await this.ensureRootDirectory();
        entries = await readdir(this.#rootDirectory, { withFileTypes: true });
      } else {
        throw error;
      }
    }
    const corrupted: { projectId: string; path: string; error: string }[] = [];
    const projectIds: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        projectIds.push(safeIdentifier(entry.name, "project id"));
      } catch (error) {
        corrupted.push({
          projectId: entry.name,
          path: join(this.#rootDirectory, entry.name, RECORD_FILE_NAME),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    projectIds.sort();
    const records: PersistedProjectRecord[] = [];
    const present = new Set(projectIds);
    for (const id of this.#recordReads.keys()) if (!present.has(id)) this.#recordReads.delete(id);
    if (projectIds.length === 0) return { records, corrupted };
    const loaded = new Array<
      | { readonly ok: true; readonly record: PersistedProjectRecord }
      | { readonly ok: false; readonly projectId: string; readonly error: unknown }
    >(projectIds.length);
    let cursor = 0;
    const workerCount = Math.min(READ_ALL_CONCURRENCY, projectIds.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      for (;;) {
        const index = cursor++;
        if (index >= projectIds.length) return;
        const id = projectIds[index]!;
        try {
          loaded[index] = { ok: true, record: await this.requireProjectRecord(id) };
        } catch (error) {
          loaded[index] = { ok: false, projectId: id, error };
        }
      }
    }));
    const hostSessionIds = new Set<string>();
    for (let index = 0; index < loaded.length; index++) {
      const item = loaded[index]!;
      if (!item.ok) {
        corrupted.push({
          projectId: item.projectId,
          path: this.recordPath(item.projectId),
          error: item.error instanceof Error ? item.error.message : String(item.error),
        });
        continue;
      }
      const record = item.record;
      let duplicateError: string | undefined;
      const claimed = new Set<string>();
      for (const session of record.sessions) {
        for (const carrier of sessionCarriers(session)) {
          if (hostSessionIds.has(carrier.hostSessionId) || claimed.has(carrier.hostSessionId)) {
            duplicateError = "Duplicate host session binding in local records: " + carrier.hostSessionId;
            break;
          }
          claimed.add(carrier.hostSessionId);
        }
        if (duplicateError !== undefined) break;
      }
      if (duplicateError === undefined) {
        for (const session of record.sessions) {
          for (const memberId of ownedMemberIds(session)) {
            if (hostSessionIds.has(memberId) || claimed.has(memberId)) {
              duplicateError = "Duplicate owned source identity in local records: " + memberId;
              break;
            }
            claimed.add(memberId);
          }
          if (duplicateError !== undefined) break;
        }
      }
      if (duplicateError !== undefined) {
        corrupted.push({
          projectId: record.project.id,
          path: this.recordPath(record.project.id),
          error: duplicateError,
        });
        continue;
      }
      for (const id of claimed) hostSessionIds.add(id);
      records.push(record);
    }
    return { records, corrupted };
  }

  async readProjectRecord(projectId: ProjectId): Promise<ProjectRecordRead | undefined> {
    const id = safeIdentifier(projectId, "project id");
    const directory = this.projectDirectory(id);
    const path = this.recordPath(id);
    try {
      // This remains a fresh filesystem observation on every read, including
      // reads issued through another Store or after another process commits.
      const stamp = recordFileStamp(await stat(path, { bigint: true }));
      const previous = this.#recordReads.get(id);
      if (previous?.stamp === stamp) return previous.read;
      this.#recordReads.delete(id);
      const file = await open(path, "r");
      let serialized: string;
      let confirmed: string | undefined;
      try {
        const before = recordFileStamp(await file.stat({ bigint: true }));
        serialized = await file.readFile("utf8");
        const after = recordFileStamp(await file.stat({ bigint: true }));
        if (before === after) {
          // A concurrent atomic replacement does not invalidate this opened
          // file's legal snapshot. It only prevents reuse under the new path.
          try { if (after === recordFileStamp(await stat(path, { bigint: true }))) confirmed = after; }
          catch { /* The opened read remains valid; the next call checks the path afresh. */ }
        }
      } finally { await file.close(); }
      let parsed: unknown;
      try { parsed = JSON.parse(serialized); }
      catch (error) { throw new Error("Project record contains invalid JSON: " + id, { cause: error }); }
      const read = parseProjectRecord(parsed, id);
      if (confirmed !== undefined) this.#recordReads.set(id, { stamp: confirmed, read: immutableRecordRead(read) });
      return read;
    } catch (error) {
      this.#recordReads.delete(id);
      if (errorCode(error) !== "ENOENT") throw error;
      try {
        const directoryStatus = await stat(directory);
        if (directoryStatus.isDirectory()) throw new Error("Project record is missing: " + id);
        throw new Error("Project path is not a directory: " + id);
      } catch (statusError) {
        if (errorCode(statusError) === "ENOENT") return undefined;
        throw statusError;
      }
    }
  }

  async requireProjectRecord(projectId: ProjectId): Promise<PersistedProjectRecord> {
    return (await this.requireProjectRead(projectId)).record;
  }

  async requireProjectRead(projectId: ProjectId): Promise<ProjectRecordRead> {
    const record = await this.readProjectRecord(projectId);
    if (record === undefined) throw new Error("Project not found: " + projectId);
    return record;
  }

  async writeProjectRecord(record: PersistedProjectRecord, beforeCommit?: () => void): Promise<void> {
    const id = record.project.id;
    const path = this.recordPath(id);
    let written = false;
    try {
      await writeFileDurable(path, JSON.stringify(recordToRaw(record), undefined, 2) + "\n",
        beforeCommit === undefined ? undefined : { beforePublish: beforeCommit });
      written = true;
    } finally {
      if (!written) this.#recordReads.delete(id);
    }
    await this.#primeRecordCache(record, path);
  }

  async #primeRecordCache(record: PersistedProjectRecord, path: string): Promise<void> {
    const id = record.project.id;
    // Deletion lifecycle records rely on exact canonical codec key order in mergeOwnedDeletion;
    // let the next read parse from disk cleanly while caching all normal hot-path writes.
    if (
      record.terminal === true
      || record.project.sourceLifecycle !== undefined
      || record.sessions.some(session =>
        session.sourceLifecycle.kind !== "available"
        || (session.carriers?.some(carrier => carrier.sourceLifecycle.kind !== "available") ?? false))
    ) {
      this.#recordReads.delete(id);
      return;
    }
    try {
      const stamp = recordFileStamp(await stat(path, { bigint: true }));
      const cloned = structuredClone(record);
      const read: ProjectRecordRead = cloned.terminal === true
        ? { record: cloned }
        : { record: cloned, communications: cloned.communicationOperations ?? EMPTY_COMMUNICATIONS };
      this.#recordReads.set(id, { stamp, read: immutableRecordRead(read) });
    } catch {
      this.#recordReads.delete(id);
    }
  }

  /** Publish only a complete new directory; incomplete staging never enters the record catalog. */
  async createProjectRecord(record: PersistedProjectRecord, prepareDirectory?: (projectId: string, directory: string) => Promise<void>): Promise<void> {
    const directory = this.projectDirectory(record.project.id);
    try {
      await lstat(directory);
      throw new Error("Project already exists: " + record.project.id);
    } catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
    const root = resolve(this.#rootDirectory), parent = dirname(root);
    // A sibling avoids reserving an id or hiding malformed directories inside the catalog.
    const staging = await mkdtemp(join(parent, "." + basename(root) + ".create-"));
    let stage: "write" | "rename" | "directory-sync" = "write";
    let published = false;
    let identity: { readonly dev: bigint; readonly ino: bigint } | undefined;
    try {
      identity = await lstat(staging, { bigint: true });
      await writeFileDurable(join(staging, RECORD_FILE_NAME), JSON.stringify(recordToRaw(record), undefined, 2) + "\n");
      // 初始配置先进入未发布目录；失败时整个项目仍未对读者可见。
      await prepareDirectory?.(record.project.id, staging);
      stage = "rename";
      await rename(staging, directory);
      published = true;
      stage = "directory-sync";
      await syncDirectory(root);
      await syncDirectory(parent);
    } catch (error) {
      let effect: "none" | "published-durability-unknown" = published ? "published-durability-unknown" : "none";
      if (!published && stage === "rename") {
        try {
          const actual = await lstat(directory, { bigint: true });
          if (identity === undefined || actual.dev === identity.dev && actual.ino === identity.ino) effect = "published-durability-unknown";
        } catch (readError) { if (errorCode(readError) !== "ENOENT") effect = "published-durability-unknown"; }
      }
      if (effect === "none") {
        try { await rm(staging, { recursive: true, force: true }); await syncDirectory(parent); }
        catch (cleanup) { console.warn("Unpublished project staging cleanup failed", cleanup); }
      }
      // An inner record may exist in staging; only the directory rename publishes the Project.
      const details = durableMutationDetails(error);
      throw new DurableMutationError(stage === "write" ? details?.stage ?? stage : stage, effect,
        error instanceof DurableMutationError ? error.cause ?? error : error);
    }
    await this.#primeRecordCache(record, this.recordPath(record.project.id));
  }

  async removeEmptyProjectDirectory(projectId: ProjectId): Promise<boolean> {
    const directory = this.projectDirectory(projectId);
    const entries = await readdir(directory);
    if (entries.length !== 1 || entries[0] !== RECORD_FILE_NAME) return false;
    await removeFileDurable(this.recordPath(projectId));
    this.#recordReads.delete(projectId);
    try { await rmdir(directory); await syncDirectory(this.#rootDirectory); }
    catch (error) { throw new DurableMutationError("directory-sync", "published-durability-unknown", error); }
    return true;
  }

  /** Internal final commit seam. The callback uses explicit Within methods, never a public mutation. */
  withMetadataWrite<T>(
    projectId: string,
    authorize: (fresh: ProjectSnapshot) => void,
    action: (scope: RootWriteScope, fresh: ProjectSnapshot) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.mutate(async scope => {
      signal?.throwIfAborted();
      const fresh = recordSnapshot(await this.requireProjectRecord(projectId));
      authorize(fresh);
      return action(scope, fresh);
    }, signal);
  }

  /**
   * Retain before ordinary admission closes. The caller publishes this capability
   * only after its prepare commits; it never admits a new business mutation.
   * Settlement still acquires the original root lock and authorizes fresh facts.
   */
  retainMetadataSettlement(projectId: string, authorize: (fresh: ProjectSnapshot) => void): MetadataSettlementWriter {
    this.#writeLifetime.signal.throwIfAborted();
    let used = false;
    return {
      write: <T>(action: (scope: RootWriteScope, fresh: ProjectSnapshot) => Promise<T>, signal?: AbortSignal): Promise<T> => {
        if (used) return Promise.reject(new Error("Metadata settlement writer is already released"));
        used = true;
        return this.#enqueueWrite(() => withRootWriteLock({ root: this.#rootDirectory, anchor: ".metadata.lock", signal }, async scope => {
          const fresh = recordSnapshot(await this.requireProjectRecord(projectId));
          authorize(fresh);
          return action(scope, fresh);
        }));
      },
      release: () => { used = true; },
    };
  }

  /** Closing cancels pending acquisition only; an entered action still drains its original I/O. */
  cancelPendingWrites(reason: unknown = new Error("Projects metadata owner is closing")): void {
    this.#writeLifetime.abort(reason);
  }

  mutate<T>(operation: (scope: RootWriteScope) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const lifetime = signal === undefined ? this.#writeLifetime.signal : AbortSignal.any([signal, this.#writeLifetime.signal]);
    return this.#enqueueWrite(() => withRootWriteLock({ root: this.#rootDirectory, anchor: ".metadata.lock", signal: lifetime }, operation));
  }

  lifecyclePublication(record: PersistedProjectRecord, committed?: (commit: LifecycleStoreCommit) => void): LifecyclePublication | undefined {
    if (committed === undefined) return undefined;
    const publication: LifecyclePublication = { sources: [...this.#sourceDispositionListeners], confirmed: new Set(), displayed: false };
    try { committed({ snapshot: recordSnapshot(record), confirmSource: () => this.#enqueueWrite(async () => {
      const current = await this.requireProjectRecord(record.project.id);
      this.publish(current, publication);
      return recordSnapshot(current);
    }) }); } catch (error) { throw new DurableMutationError("source-publication", "durable", error); }
    return publication;
  }

  publishCommitted(record: PersistedProjectRecord, publication?: LifecyclePublication): void {
    try { this.publish(record, publication); }
    catch (error) { throw new DurableMutationError("source-publication", "durable", error); }
  }

  publish(record: PersistedProjectRecord, publication?: LifecyclePublication): void {
    for (const listener of publication?.sources ?? [...this.#sourceDispositionListeners]) {
      if (publication?.confirmed.has(listener)) continue;
      listener(recordSnapshot(record));
      publication?.confirmed.add(listener);
    }
    if (publication?.displayed) return;
    if (publication !== undefined) publication.displayed = true;
    // 普通显示订阅不能把已提交且source已确认的事实改报为保存失败；不重发通知。
    for (const listener of [...this.#listeners]) {
      try { listener(recordSnapshot(record)); }
      catch (error) { this.#observerFailure(error); }
    }
  }

  /** Read-only queries wait for queued writes without serializing against each other. */
  enqueue<T>(operation: () => Promise<T>): Promise<T> {
    return this.#serial.then(operation, operation);
  }

  #enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#serial.then(operation, operation);
    this.#serial = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
