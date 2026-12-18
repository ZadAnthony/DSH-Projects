import type { ISessions } from "@deepseek-ai/dsh-api-session-controller/client";
import type { HostObservable } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";

import type {
  ProjectDetail,
  ProjectNavigationTarget,
} from "../public-types.ts";
import { projectSourceNavigation } from "./workflow-navigation.ts";
import { projectDocumentCopy } from "./ui/copy.ts";
import { createFeatureActions } from "./controller/feature-actions.ts";
import {
  ProjectReferenceManager,
  projectCarrierIdentity,
} from "./controller/references.ts";
import {
  valueOf,
  type NativeFileOpenPort,
  type ProjectBackgroundBotStatus,
  type ProjectId,
  type ProjectLogicalBinding,
  type ProjectPanelBindingPort,
  type ProjectPanelNavigation,
  type ProjectPanelReference,
  type ProjectPanelReferences,
  type ProjectPermanentDeleteIntent,
  type ProjectSessionId,
  type ProjectsPanelActions,
  type ProjectsPanelCoreActions,
  type ProjectsRemote,
  type ProjectWatchInterruption,
} from "./controller/types.ts";
import { createObservableSlot, ProjectWatchManager } from "./controller/watch.ts";

function controllerCopy() {
  return projectDocumentCopy(typeof document === "undefined" ? undefined : document);
}

export {
  projectCarrierIdentity,
  type NativeFileOpenPort,
  type ProjectBackgroundBotStatus,
  type ProjectLogicalBinding,
  type ProjectPanelBindingPort,
  type ProjectPanelNavigation,
  type ProjectPanelReference,
  type ProjectPanelReferences,
  type ProjectPermanentDeleteIntent,
  type ProjectsPanelActions,
  type ProjectsPanelCoreActions,
  type ProjectsRemote,
  type ProjectWatchInterruption,
};

/** Holds the exact two Client Session references while this Projects panel is open. */
export class ProjectsPanelController {
  private readonly refs: ProjectReferenceManager;
  private readonly watcher: ProjectWatchManager;
  private readonly navigationSlot = createObservableSlot<ProjectPanelNavigation | undefined>(undefined);
  private navigationId = 0;

  constructor(
    private readonly remote: ProjectsRemote,
    sessions: Pick<ISessions, "retain">,
    private readonly nativeFiles?: NativeFileOpenPort,
    connectionGeneration?: HostObservable<unknown>,
    private readonly bindings?: ProjectPanelBindingPort,
    private readonly focusInput?: (sessionId: SessionId) => void,
  ) {
    this.refs = new ProjectReferenceManager(sessions, bindings);
    this.watcher = new ProjectWatchManager(remote, connectionGeneration, (detail) => {
      this.bindings?.adoptDetail(detail);
      this.refs.applySourceInvalidations(detail);
    });
  }

  actions(): ProjectsPanelCoreActions {
    const features = createFeatureActions({
      remote: this.remote,
      nativeFiles: this.nativeFiles,
      getWatchEpoch: () => this.watcher.epoch,
      getWatchedProjectId: () => this.watcher.projectId,
      watchProject: (detail) => this.watcher.watchProject(detail),
      release: () => this.release(),
      applySourceInvalidations: (detail) => this.refs.applySourceInvalidations(detail),
      beforePermanentDelete: (intent) => this.bindings?.beforePermanentDelete?.(intent),
      sourceRead: (source, read) => this.refs.sourceRead(source, read),
      hasUnavailableSource: (hostSessionId) => this.refs.hasUnavailableSource(hostSessionId),
      getUnavailableSource: (hostSessionId) => this.refs.getUnavailableSource(hostSessionId),
    });

    return {
      hooks: {
        projectDetail: this.watcher.detailSource,
        projectWatchInterruption: this.watcher.watchInterruptionSource,
        projectMemoryNotice: this.watcher.memoryNoticeSource,
        projectNavigation: this.navigationSlot.observable,
      },
      ...features,
      memoryWatchDisconnected: this.watcher.memoryWatchDisconnectedSource,
      locateProjectSource: async (projectId, source, read) => {
        const assertCurrent = this.beginNavigation();
        const detail = await this.readNavigationProject(projectId, assertCurrent);
        this.refs.applySourceInvalidations(detail);
        const target = projectSourceNavigation(detail, source, read);
        if (target === undefined) throw new Error(controllerCopy()('controller.sourceNoNavigationTarget'));
        const session = detail.sessions.find(row => row.id === target.sessionId);
        const carrier = session?.carriers?.find(row => row.isCurrent && row.hostSessionId === session.hostSessionId);
        assertCurrent();
        const assertOpened = await this.openTarget(projectId, target, target.source === undefined ? { hostSessionId: source.hostSessionId,
          sessionCreatedAt: carrier?.sessionCreatedAt } : undefined);
        assertOpened();
        await this.bindings?.onSourceFocus?.({ detail, source, read });
      },
      watchProject: (detail) => {
        this.watcher.watchProject(detail);
      },
      beginNavigation: () => this.beginNavigation(),
      openTarget: async (projectId, target, expectedCarrier) => {
        await this.openTarget(projectId, target, expectedCarrier);
      },
      focusConversationInput: role => {
        const sessionId = this.refs.getActiveSessionId(role);
        if (sessionId !== undefined) this.focusInput?.(sessionId);
      },
      activate: (detail, executionSessionId) =>
        this.activate(detail, executionSessionId),
      release: () => {
        this.release();
      },
    };
  }

  activate(
    detail: ProjectDetail,
    executionSessionId?: ProjectSessionId,
  ): ProjectPanelReferences {
    return this.refs.activate(detail, executionSessionId);
  }

  release(): void {
    this.navigationId++;
    this.watcher.stopWatching();
    this.navigationSlot.emit(undefined);
    this.refs.release();
  }

  /** End the root controller lifetime, including connection-generation observation. */
  dispose(): void {
    this.watcher.dispose();
    this.release();
  }

  private async openTarget(
    projectId: ProjectId,
    target: ProjectNavigationTarget,
    expectedCarrier?: { readonly hostSessionId: string; readonly sessionCreatedAt?: number | undefined },
  ): Promise<() => void> {
    const assertCurrent = this.beginNavigation();
    const requestId = this.navigationId;
    const detail = await this.readNavigationProject(projectId, assertCurrent);
    this.refs.applySourceInvalidations(detail);
    this.assertTarget(detail, target);
    if (expectedCarrier !== undefined) {
      const session = detail.sessions.find(row => row.id === target.sessionId);
      const carrier = session?.carriers?.find(row => row.isCurrent && row.hostSessionId === session.hostSessionId);
      if (session?.hostSessionId !== expectedCarrier.hostSessionId
        || expectedCarrier.sessionCreatedAt !== undefined && carrier?.sessionCreatedAt !== expectedCarrier.sessionCreatedAt)
        throw new Error(controllerCopy()('controller.carrierChanged'));
    }
    const keepExecution =
      this.watcher.projectId === projectId
        ? this.refs.executionSessionId
        : undefined;
    this.watcher.watchProject(detail);
    this.navigationSlot.emit({
      id: requestId, detail, target,
      executionSessionId: target.kind === "execution" ? target.sessionId : keepExecution,
    });
    return assertCurrent;
  }

  /** Existing generation is shared by body links, cards, and exact-source navigation. */
  private beginNavigation(): () => void {
    const requestId = ++this.navigationId;
    return () => {
      if (requestId !== this.navigationId) throw new DOMException('Project navigation was superseded or closed', 'AbortError');
    };
  }

  private async readNavigationProject(projectId: ProjectId, assertCurrent: () => void): Promise<ProjectDetail> {
    const result = await this.remote.get({ projectId }).catch(error => { assertCurrent(); throw error; });
    assertCurrent();
    return valueOf(result);
  }

  private assertTarget(
    detail: ProjectDetail,
    target: ProjectNavigationTarget,
  ): void {
    if (detail.project.sourceLifecycle !== undefined) throw new Error(controllerCopy()("controller.projectDeletingSourceUnavailable"));
    const session = detail.sessions.find(
      (candidate) => candidate.id === target.sessionId,
    );
    if (session === undefined || session.role !== target.kind)
      throw new Error(
        `Projects session target is not part of ${detail.project.id}: ${target.sessionId}`,
      );
    if (target.source !== undefined) {
      const source = target.source;
      const carrier = session.carriers?.find(row => row.hostSessionId === source.hostSessionId);
      if (source.kind !== 'native-event' || source.version !== 1 || source.projectId !== detail.project.id || source.sessionId !== session.id
        || carrier?.sourceKind !== 'available' || carrier.sessionCreatedAt !== source.sessionCreatedAt
        || this.refs.hasUnavailableSource(source.hostSessionId))
        throw new Error('Exact retained navigation source is unavailable.');
    } else if (this.refs.hasUnavailableSource(session.hostSessionId)) {
      throw new Error('Current navigation target is unavailable.');
    }
  }
}
