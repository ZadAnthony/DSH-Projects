import type { RemoteStreamHandle } from "@deepseek-ai/dsh-typert-protocol";
import type { HostObservable } from "@deepseek-ai/dsh-client-ui-slots/client";

import type { ProjectMemoryNotice } from "../../memory/memory-types.ts";
import type { ProjectDetail } from "../../public-types.ts";
import type {
  ProjectId,
  ProjectsRemote,
  ProjectWatchInterruption,
} from "./types.ts";

export interface ObservableSlot<T> {
  readonly observable: HostObservable<T>;
  get(): T;
  /** Notify listeners only when the snapshot reference changes. */
  set(value: T): void;
  /** Always update and notify listeners, even if the value is referentially equal. */
  emit(value: T): void;
}

export function createObservableSlot<T>(initial: T): ObservableSlot<T> {
  let current = initial;
  const listeners = new Set<() => void>();
  const observable: HostObservable<T> = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    observable,
    get: () => current,
    set: (value) => {
      if (current === value) return;
      current = value;
      for (const listener of listeners) listener();
    },
    emit: (value) => {
      current = value;
      for (const listener of listeners) listener();
    },
  };
}

/** Manages detail & memory watch streams, epoch guards, and HostObservable snapshots. */
export class ProjectWatchManager {
  private watchedProjectId: ProjectId | undefined;
  private watch: RemoteStreamHandle<ProjectDetail, never> | undefined;
  private watchEpoch = 0;
  private lastPublished:
    | {
        readonly projectId: ProjectId;
        readonly revision: number;
        readonly updatedAt: string;
        readonly fingerprint: string;
      }
    | undefined;
  private memoryWatch: RemoteStreamHandle<ProjectMemoryNotice, never> | undefined;
  private memoryWatchAbort: AbortController | undefined;
  private readonly detailSlot = createObservableSlot<ProjectDetail | undefined>(undefined);
  private readonly watchInterruptionSlot = createObservableSlot<ProjectWatchInterruption | undefined>(undefined);
  private readonly memoryNoticeSlot = createObservableSlot<ProjectMemoryNotice | undefined>(undefined);
  private readonly memoryWatchDisconnectedSlot = createObservableSlot<boolean>(false);
  private readonly unsubscribeGeneration: (() => void) | undefined;

  constructor(
    private readonly remote: Pick<ProjectsRemote, "watch" | "watchMemoryChanges">,
    connectionGeneration: HostObservable<unknown> | undefined,
    private readonly onDetailPublished: (detail: ProjectDetail) => void,
  ) {
    this.unsubscribeGeneration = connectionGeneration?.subscribe(() => {
      if (connectionGeneration.getSnapshot() !== undefined && this.watchedProjectId !== undefined) {
        this.lastPublished = undefined;
        this.startWatch(this.watchedProjectId);
      } else {
        this.stopMemoryWatching();
      }
    });
  }

  get epoch(): number {
    return this.watchEpoch;
  }

  get projectId(): ProjectId | undefined {
    return this.watchedProjectId;
  }

  get detailSource(): HostObservable<ProjectDetail | undefined> {
    return this.detailSlot.observable;
  }

  get watchInterruptionSource(): HostObservable<ProjectWatchInterruption | undefined> {
    return this.watchInterruptionSlot.observable;
  }

  get memoryNoticeSource(): HostObservable<ProjectMemoryNotice | undefined> {
    return this.memoryNoticeSlot.observable;
  }

  get memoryWatchDisconnected(): boolean {
    return this.memoryWatchDisconnectedSlot.get();
  }

  get memoryWatchDisconnectedSource(): HostObservable<boolean> {
    return this.memoryWatchDisconnectedSlot.observable;
  }

  /** Publish the current snapshot and consume later commits for this Project only. */
  watchProject(detail: ProjectDetail): void {
    const projectId = detail.project.id;
    if (this.watchedProjectId === projectId) {
      this.publishDetail(detail);
      return;
    }
    this.stopWatching();
    this.publishDetail(detail);
    this.watchedProjectId = projectId;
    this.startWatch(projectId);
  }

  stopWatching(): void {
    this.watchEpoch++;
    this.watchInterruptionSlot.set(undefined);
    this.stopMemoryWatching();
    const stream = this.watch;
    this.watch = undefined;
    this.watchedProjectId = undefined;
    stream?.dispose();
    this.publishDetail(undefined);
  }

  dispose(): void {
    this.unsubscribeGeneration?.();
  }

  /** A physical watch ends with its carrier; each ready connection needs a fresh Store snapshot. */
  private startWatch(projectId: ProjectId): void {
    const epoch = ++this.watchEpoch;
    this.stopMemoryWatching();
    const previous = this.watch;
    this.watch = undefined;
    previous?.dispose();
    try {
      const stream = this.remote.watch({ projectId });
      this.watch = stream;
      void this.consumeWatch(projectId, stream, epoch);
    } catch (error: unknown) {
      console.warn("[projects] could not start Project watch:", error);
      this.watchInterruptionSlot.set({ projectId, message: error instanceof Error ? error.message : String(error) });
    }
    if (this.detailSlot.get()?.project.sourceLifecycle === undefined) this.startMemoryWatch(projectId, epoch);
  }

  private startMemoryWatch(projectId: ProjectId, epoch: number): void {
    const abort = new AbortController();
    this.memoryWatchAbort = abort;
    this.memoryWatchDisconnectedSlot.set(false);
    try {
      const stream = this.remote.watchMemoryChanges({ projectId }, abort.signal);
      this.memoryWatch = stream;
      void (async () => {
        try {
          for await (const notice of stream) {
            if (this.memoryWatch !== stream || this.watchEpoch !== epoch ||
              this.watchedProjectId !== projectId || abort.signal.aborted) return;
            if (notice.projectId !== projectId) continue;
            this.memoryWatchDisconnectedSlot.set(false);
            this.memoryNoticeSlot.set(notice);
          }
          if (this.memoryWatch === stream && this.watchEpoch === epoch &&
            this.watchedProjectId === projectId && !abort.signal.aborted &&
            this.detailSlot.get()?.project.sourceLifecycle === undefined) {
            this.memoryWatchDisconnectedSlot.set(true);
          }
        } catch (error: unknown) {
          if (this.memoryWatch === stream && this.watchEpoch === epoch &&
            this.watchedProjectId === projectId && !abort.signal.aborted &&
            this.detailSlot.get()?.project.sourceLifecycle === undefined) {
            console.warn("[projects] Memory notice watch stopped:", error);
            this.memoryWatchDisconnectedSlot.set(true);
          }
        }
      })();
    } catch (error: unknown) {
      console.warn("[projects] could not start Memory notice watch:", error);
      if (this.watchEpoch === epoch && this.watchedProjectId === projectId &&
        !abort.signal.aborted && this.detailSlot.get()?.project.sourceLifecycle === undefined) {
        this.memoryWatchDisconnectedSlot.set(true);
      }
    }
  }

  private stopMemoryWatching(): void {
    const stream = this.memoryWatch;
    this.memoryWatch = undefined;
    this.memoryWatchAbort?.abort();
    this.memoryWatchAbort = undefined;
    stream?.dispose();
    this.memoryNoticeSlot.set(undefined);
    this.memoryWatchDisconnectedSlot.set(false);
  }

  private async consumeWatch(
    projectId: ProjectId,
    stream: RemoteStreamHandle<ProjectDetail, never>,
    epoch: number,
  ): Promise<void> {
    let message: string | undefined;
    try {
      for await (const detail of stream) {
        if (
          this.watch !== stream ||
          this.watchedProjectId !== projectId ||
          this.watchEpoch !== epoch
        )
          return;
        if (detail.project.id !== projectId) continue;
        const wasInterrupted = this.watchInterruptionSlot.get() !== undefined;
        this.watchInterruptionSlot.set(undefined);
        if (!wasInterrupted && this.sameAsLastPublished(detail)) continue;
        this.publishDetail(detail);
      }
    } catch (error: unknown) {
      if (
        this.watch === stream &&
        this.watchedProjectId === projectId &&
        this.watchEpoch === epoch
      ) {
        console.warn("[projects] Project watch stopped:", error);
        message = error instanceof Error ? error.message : String(error);
      }
    } finally {
      // 正常终态同样不再提供更新；切项目、主动关闭和旧连接退出不误报。
      if (this.watch === stream && this.watchedProjectId === projectId && this.watchEpoch === epoch
        && this.detailSlot.get()?.project.sourceLifecycle === undefined) {
        this.watchInterruptionSlot.set({ projectId, ...(message === undefined ? {} : { message }) });
      }
    }
  }

  private sameAsLastPublished(detail: ProjectDetail): boolean {
    const last = this.lastPublished;
    if (
      last === undefined ||
      last.projectId !== detail.project.id ||
      last.revision !== detail.project.revision ||
      last.updatedAt !== detail.project.updatedAt
    )
      return false;
    return last.fingerprint === JSON.stringify(detail);
  }

  private publishDetail(detail: ProjectDetail | undefined): void {
    if (detail === undefined) {
      this.lastPublished = undefined;
    } else {
      this.lastPublished = {
        projectId: detail.project.id,
        revision: detail.project.revision,
        updatedAt: detail.project.updatedAt,
        fingerprint: JSON.stringify(detail),
      };
      this.onDetailPublished(detail);
    }
    if (detail?.project.sourceLifecycle !== undefined) this.stopMemoryWatching();
    this.detailSlot.set(detail);
  }
}
