import type {
  ISessions,
  SessionReference,
  SessionRetainOptions,
} from "@deepseek-ai/dsh-api-session-controller/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";

import type {
  ProjectDetail,
  ProjectNativeSourceRead,
  ProjectSessionRecord,
  ProjectUnavailableSource,
} from "../../public-types.ts";
import type { NativeProjectSource } from "../../shared/source-types.ts";
import { projectDocumentCopy } from "../ui/copy.ts";
import type {
  ProjectPanelBindingPort,
  ProjectPanelReference,
  ProjectPanelReferences,
  ProjectSessionId,
} from "./types.ts";

function controllerCopy() {
  return projectDocumentCopy(typeof document === "undefined" ? undefined : document);
}

function mainSession(detail: ProjectDetail): ProjectSessionRecord {
  const session = detail.sessions.find(
    (candidate) => candidate.role === "main",
  );
  if (session === undefined)
    throw new Error(`Projects detail ${detail.project.id} has no main session`);
  return session;
}

function executionSession(
  detail: ProjectDetail,
  sessionId: ProjectSessionId | undefined,
): ProjectSessionRecord | undefined {
  if (sessionId === undefined) return undefined;
  return detail.sessions.find(
    (candidate) => candidate.id === sessionId && candidate.role === "execution",
  );
}

/**
 * Identify a committed carrier using its native header creation time when known.
 * @param session - logical session from the current Store snapshot.
 * @returns exact current carrier comparison key.
 */
export function projectCarrierIdentity(session: ProjectSessionRecord): string {
  const current = session.carriers?.find(carrier => carrier.isCurrent && carrier.hostSessionId === session.hostSessionId);
  return `${session.hostSessionId}:${current?.sessionCreatedAt ?? "unknown"}`;
}

export function unavailableReason(source: ProjectUnavailableSource): string {
  const copy = controllerCopy();
  return source.kind === "deleted" ? copy("project.sources.deleted")
    : source.kind === "deleting" ? copy("project.sources.deleting") : copy("project.sources.partial");
}

/** Owns one exact reference through retirement and its committed Provider occurrences. */
export class ProjectReferenceOwner {
  private mounts = 0;
  private retired = false;
  private released = false;
  constructor(readonly reference: SessionReference, readonly readOnly: boolean, private readonly onRelease: () => void) {}
  mount(): () => void {
    if (this.released) throw new Error("Projects screen reference is retired");
    this.mounts++;
    let mounted = true;
    return () => { if (!mounted) return; mounted = false; this.mounts--; this.finish(); };
  }
  retire(): void { this.retired = true; this.finish(); }
  holdUntil(pending: Promise<void>): void {
    const release = this.mount();
    void pending.then(release, release);
  }
  private finish(): void {
    if (!this.retired || this.mounts !== 0 || this.released) return;
    this.released = true;
    this.reference.release(); this.onRelease();
  }
}

/** Manages retained session references, invalidations, and terminalization handoff for the panel. */
export class ProjectReferenceManager {
  private currentReferences: ProjectPanelReferences | undefined;
  private readonly bindingHolds = new Set<() => void>();
  private main: ProjectReferenceOwner | undefined;
  private execution: ProjectReferenceOwner | undefined;
  /** Only live screen owners awaiting their committed unmount; no business state is duplicated. */
  private readonly referenceOwners = new Set<ProjectReferenceOwner>();
  private readonly pendingTerminalization = new Set<SessionId>();
  private executionProjectSessionId: ProjectSessionId | undefined;
  private readonly unavailableSources = new Map<string, ProjectUnavailableSource>();

  constructor(
    private readonly sessions: Pick<ISessions, "retain">,
    private readonly bindings?: ProjectPanelBindingPort,
  ) {}

  get executionSessionId(): ProjectSessionId | undefined {
    return this.executionProjectSessionId;
  }

  getActiveSessionId(role: "main" | "execution"): SessionId | undefined {
    const owner = role === "main" ? this.main : this.execution;
    return owner?.reference.sessionId;
  }

  hasUnavailableSource(hostSessionId: string): boolean {
    return this.unavailableSources.has(hostSessionId);
  }

  getUnavailableSource(hostSessionId: string): ProjectUnavailableSource | undefined {
    return this.unavailableSources.get(hostSessionId);
  }

  sourceRead(source: NativeProjectSource, read: ProjectNativeSourceRead): ProjectNativeSourceRead {
    const unavailable = this.unavailableSources.get(source.hostSessionId);
    return unavailable === undefined ? read : { resolved: false, hostSessionId: source.hostSessionId,
      items: [], reason: unavailableReason(unavailable) };
  }

  activate(
    detail: ProjectDetail,
    executionSessionId?: ProjectSessionId,
  ): ProjectPanelReferences {
    this.applySourceInvalidations(detail);
    if (detail.project.sourceLifecycle !== undefined) throw new Error(controllerCopy()("controller.projectDeletingOnlyResults"));
    const main = mainSession(detail);
    if (this.unavailableSources.has(main.hostSessionId)) throw new Error(controllerCopy()("controller.mainSessionUnavailable"));
    const candidate = executionSession(detail, executionSessionId);
    const execution = candidate !== undefined && !this.unavailableSources.has(candidate.hostSessionId) ? candidate : undefined;
    const projectReadOnly = detail.project.archived || detail.pendingRestores?.some(item => item.scope === "project") === true;
    const mainReadOnly = projectReadOnly || detail.modelInitializationErrors?.some(item => item.hostSessionId === main.hostSessionId) === true;
    const executionReadOnly = projectReadOnly || execution?.archived === true
      || detail.modelInitializationErrors?.some(item => item.hostSessionId === execution?.hostSessionId) === true
      || detail.pendingRestores?.some(item => item.scope === "session" && item.sessionId === execution?.id) === true;
    this.bindings?.adoptDetail(detail);
    const previousMain = this.main;
    const previousExecution = this.execution;
    const mainIdentity = projectCarrierIdentity(main);
    const previousIdentity = this.currentReferences?.mainIdentity;
    this.main = this.replace(this.main, main.hostSessionId, mainReadOnly, previousIdentity !== undefined && previousIdentity !== mainIdentity);
    this.execution = this.replace(this.execution, execution?.hostSessionId, executionReadOnly, this.currentReferences?.executionIdentity !== undefined && this.currentReferences.executionIdentity !== (execution === undefined ? undefined : projectCarrierIdentity(execution)));
    this.executionProjectSessionId = execution?.id;
    const current = this.currentReferences;
    if (current?.main.reference === this.main.reference && current.execution?.reference === this.execution?.reference
      && current.mainIdentity === mainIdentity && current.executionIdentity === (execution === undefined ? undefined : projectCarrierIdentity(execution)) && current.main.readOnly === mainReadOnly && current.execution?.readOnly === (execution === undefined ? undefined : executionReadOnly)) return current;
    const mainOwner = this.main, executionOwner = this.execution;
    const present = (owner: ProjectReferenceOwner, session: ProjectSessionRecord, readOnly: boolean): ProjectPanelReference => ({
      reference: owner.reference, readOnly, detail, session,
    });
    const pending: Promise<void>[] = [];
    const bind = (owner: ProjectReferenceOwner, session: ProjectSessionRecord, readOnly: boolean, previous: ProjectReferenceOwner | undefined): void => {
      const operation = this.bindings?.onLogicalBinding({ detail, session, reference: owner.reference, readOnly,
        ...(previous === undefined ? {} : { previousHostSessionId: previous.reference.sessionId }) });
      if (operation !== undefined) {
        const ready = Promise.resolve(operation);
        const release = owner.mount();
        this.bindingHolds.add(release);
        void ready.then(() => { this.bindingHolds.delete(release); release(); }, () => { this.bindingHolds.delete(release); release(); });
        pending.push(ready);
      }
    };
    bind(mainOwner, main, mainReadOnly, previousMain);
    if (executionOwner !== undefined && execution !== undefined) bind(executionOwner, execution, executionReadOnly, previousExecution);
    const inputReady = pending.length === 0 ? undefined : Promise.all(pending).then(() => {});
    // Initial presentation may be canceled before React subscribes to this promise.
    void inputReady?.catch(() => {});
    this.currentReferences = {
      main: present(mainOwner, main, mainReadOnly), mainIdentity, executionIdentity: execution === undefined ? undefined : projectCarrierIdentity(execution),
      ...(inputReady === undefined ? {} : { inputReady }),
      execution: executionOwner === undefined || execution === undefined ? undefined : present(executionOwner, execution, executionReadOnly),
      executionSessionId: execution?.id,
      mount: () => {
        const mainUnmount = mainOwner.mount(), executionUnmount = executionOwner?.mount();
        return () => { executionUnmount?.(); mainUnmount(); };
      },
    };
    return this.currentReferences;
  }

  release(): void {
    const main = this.main, execution = this.execution;
    this.currentReferences = undefined; this.main = undefined; this.execution = undefined;
    this.executionProjectSessionId = undefined;
    for (const release of this.bindingHolds) release();
    this.bindingHolds.clear();
    execution?.retire(); main?.retire();
  }

  /** Refuse reads immediately; withdraw mounted Providers before terminalizing their binding. */
  applySourceInvalidations(detail: ProjectDetail): void {
    for (const source of detail.unavailableSources) {
      this.unavailableSources.set(source.hostSessionId, source);
      const id = source.hostSessionId as SessionId;
      this.pendingTerminalization.add(id);
      if (this.main?.reference.sessionId === id) {
        const owner = this.main; this.main = undefined; this.currentReferences = undefined; owner.retire();
      }
      if (this.execution?.reference.sessionId === id) {
        const owner = this.execution; this.execution = undefined; this.currentReferences = undefined;
        this.executionProjectSessionId = undefined; owner.retire();
      }
    }
    this.flushTerminalizations();
  }

  private flushTerminalizations(): void {
    for (const id of this.pendingTerminalization) {
      if ([...this.referenceOwners].some(owner => owner.reference.sessionId === id)) continue;
      this.pendingTerminalization.delete(id);
      this.bindings?.sourceInvalidated?.(id);
    }
  }

  private replace(current: ProjectReferenceOwner | undefined, sessionId: string, readOnly: boolean, force?: boolean): ProjectReferenceOwner;
  private replace(current: ProjectReferenceOwner | undefined, sessionId: string | undefined, readOnly: boolean, force?: boolean): ProjectReferenceOwner | undefined;
  private replace(current: ProjectReferenceOwner | undefined, sessionId: string | undefined, readOnly: boolean, force = false): ProjectReferenceOwner | undefined {
    if (sessionId === undefined) { current?.retire(); return undefined; }
    if (!force && current?.reference.sessionId === sessionId && current.readOnly === readOnly) return current;
    const options: SessionRetainOptions = { source: "projectsPanel" };
    const reference = this.bindings?.retainPanelSession === undefined
      ? this.sessions.retain(sessionId as SessionId, options)
      : this.bindings.retainPanelSession(sessionId as SessionId, options, readOnly);
    const owner = new ProjectReferenceOwner(reference, readOnly, () => { this.referenceOwners.delete(owner); this.flushTerminalizations(); });
    this.referenceOwners.add(owner);
    current?.retire();
    return owner;
  }
}
