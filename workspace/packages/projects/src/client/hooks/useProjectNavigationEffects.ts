import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import type {
  ProjectDetail,
  ProjectSessionRecord,
} from "../../public-types.ts";
import type { ReplySessionLinkTarget } from "../../shared/reply-session-links.ts";
import {
  projectCarrierIdentity,
  type ProjectPanelNavigation,
  type ProjectsPanelActions,
} from "../controller.ts";
import type {
  Screen,
  useWorkspaceLayout,
} from "./useWorkspaceLayout.ts";
import type { useProjectReadingState } from "./useProjectReadingState.ts";
import type {
  ReferenceRefreshRequest,
  useProjectLifecycleDialogs,
} from "./useProjectLifecycleDialogs.ts";

type Translate = PropsLocale<"projects">["t"];

export function useProjectNavigationEffects({
  screen,
  setScreen,
  projectDetail,
  projectNavigation,
  referenceRefresh,
  setReferenceRefresh,
  viewEpoch,
  replyNavigation,
  activate,
  watchProject,
  release,
  readProjectSnapshot,
  beginNavigation,
  layout,
  reading,
  lifecycle,
  resetSide,
  setExecutionCreateOrigin,
  setSettingsWindow,
  setBusy,
  setError,
  setWarning,
  t,
}: {
  readonly screen: Screen;
  readonly setScreen: Dispatch<SetStateAction<Screen>>;
  readonly projectDetail: ProjectDetail | undefined;
  readonly projectNavigation: ProjectPanelNavigation | undefined;
  readonly referenceRefresh: ReferenceRefreshRequest | undefined;
  readonly setReferenceRefresh: Dispatch<
    SetStateAction<ReferenceRefreshRequest | undefined>
  >;
  readonly viewEpoch: MutableRefObject<number>;
  readonly replyNavigation: MutableRefObject<AbortController | undefined>;
  readonly activate: ProjectsPanelActions["activate"];
  readonly watchProject: ProjectsPanelActions["watchProject"];
  readonly release: ProjectsPanelActions["release"];
  readonly readProjectSnapshot: ProjectsPanelActions["readProjectSnapshot"];
  readonly beginNavigation: ProjectsPanelActions["beginNavigation"];
  readonly layout: ReturnType<typeof useWorkspaceLayout>;
  readonly reading: ReturnType<typeof useProjectReadingState>;
  readonly lifecycle: ReturnType<typeof useProjectLifecycleDialogs>;
  readonly resetSide: () => void;
  readonly setExecutionCreateOrigin: Dispatch<
    SetStateAction<"central" | "overview" | undefined>
  >;
  readonly setSettingsWindow: (value: undefined) => void;
  readonly setBusy: Dispatch<SetStateAction<boolean>>;
  readonly setError: Dispatch<SetStateAction<string | undefined>>;
  readonly setWarning: Dispatch<SetStateAction<string | undefined>>;
  readonly t: Translate;
}) {
  const currentProjectDetail = useRef(projectDetail);
  currentProjectDetail.current = projectDetail;
  const lastProjectId = useRef<string | undefined>(
    screen.kind === "project" ? screen.projectId : undefined,
  );
  if (screen.kind === "project") lastProjectId.current = screen.projectId;
  else if (screen.kind === "list") lastProjectId.current = undefined;
  const replyCommittedDetail = useRef<ProjectDetail | undefined>(undefined);
  const handledNavigation = useRef<ProjectPanelNavigation["id"] | undefined>(
    undefined,
  );

  useEffect(
    () => () => {
      viewEpoch.current++;
      replyNavigation.current?.abort();
      release();
    },
    [release],
  );

  useEffect(() => {
    // A controller release withdraws detail first. Drop the old screen before a later
    // same-project snapshot can make its retired references renderable again.
    if (projectDetail === undefined && screen.kind === "project") {
      setReferenceRefresh(undefined);
      setScreen({ kind: "loading" });
    }
  }, [projectDetail, screen.kind]);

  useEffect(() => {
    if (
      projectNavigation === undefined ||
      handledNavigation.current === projectNavigation.id
    )
      return;
    handledNavigation.current = projectNavigation.id;
    replyNavigation.current?.abort();
    const epoch = ++viewEpoch.current;
    const targetProjectId = projectNavigation.detail.project.id;
    const currentProjectId =
      screen.kind === "project" ? screen.projectId : lastProjectId.current;
    const sameProject = currentProjectId === targetProjectId;
    lastProjectId.current = targetProjectId;
    const readingCurrentProject =
      projectNavigation.target.source !== undefined &&
      screen.kind === "project" &&
      screen.projectId === targetProjectId;
    if (!readingCurrentProject) {
      setReferenceRefresh({
        detail: projectNavigation.detail,
        executionSessionId: projectNavigation.executionSessionId,
        epoch,
        navigationId: projectNavigation.id,
      });
      setScreen({ kind: "loading" });
    }
    layout.setVisibleConversation(projectNavigation.target.kind);
    layout.setShowExecutionList(false);
    layout.executionListFocus.current = false;
    layout.setOverviewOpen(projectNavigation.target.source !== undefined);
    layout.setSideView(
      projectNavigation.target.source !== undefined ? "sources" : "sessions",
    );
    layout.setFeedbackFocus(
      projectNavigation.target.source === undefined &&
        projectNavigation.target.focusEventSeq === undefined
        ? projectNavigation.target.sessionId
        : undefined,
    );
    setExecutionCreateOrigin(undefined);
    setSettingsWindow(undefined);
    if (sameProject) {
      reading.clearReadingPanels();
    } else {
      reading.resetReadingState();
    }
    setBusy(false);
    setError(undefined);
    setWarning(undefined);
    lifecycle.clearLifecycleFeedback();
  }, [projectNavigation]);

  useEffect(() => {
    if (referenceRefresh === undefined || screen.kind !== "loading") return;
    if (
      (referenceRefresh.epoch !== undefined &&
        referenceRefresh.epoch !== viewEpoch.current) ||
      (referenceRefresh.navigationId !== undefined &&
        referenceRefresh.navigationId !== projectNavigation?.id)
    ) {
      setReferenceRefresh(undefined);
      return;
    }
    // 此时前一帧的 SessionProvider 已卸载，才能安全替换只读引用。
    setReferenceRefresh(undefined);
    const detail =
      projectDetail?.project.id === referenceRefresh.detail.project.id
        ? projectDetail
        : referenceRefresh.detail;
    if (
      detail.project.sourceLifecycle !== undefined ||
      detail.unavailableSources.some((source) =>
        detail.sessions.some(
          (session) =>
            session.role === "main" &&
            session.hostSessionId === source.hostSessionId,
        ),
      )
    ) {
      setScreen({ kind: "deletion", projectId: detail.project.id });
      return;
    }
    const references = activate(detail, referenceRefresh.executionSessionId);
    const epoch = viewEpoch.current;
    const present = (): void => {
      if (epoch !== viewEpoch.current) return;
      setScreen({ kind: "project", projectId: detail.project.id, references });
    };
    if (references.inputReady === undefined) present();
    else
      void references.inputReady.then(present, () => {
        if (epoch !== viewEpoch.current) return;
        setError(t("project.handoff.error"));
        present();
      });
  }, [activate, referenceRefresh, screen.kind, projectNavigation, projectDetail]);

  useEffect(() => {
    if (
      referenceRefresh !== undefined ||
      screen.kind !== "project" ||
      projectDetail?.project.id !== screen.projectId
    )
      return;
    if (projectDetail.project.sourceLifecycle !== undefined) {
      setSettingsWindow(undefined);
      resetSide();
      setScreen({ kind: "deletion", projectId: screen.projectId });
      return;
    }
    const unavailable = new Set(
      projectDetail.unavailableSources.map((source) => source.hostSessionId),
    );
    if (unavailable.has(screen.references.main.reference.sessionId)) {
      setScreen({ kind: "deletion", projectId: screen.projectId });
      return;
    }
    const execution = projectDetail.sessions.find(
      (item) =>
        item.id === screen.references.executionSessionId &&
        !unavailable.has(item.hostSessionId),
    );
    const main = projectDetail.sessions.find(
      (item) =>
        item.id === projectDetail.project.mainSessionId && item.role === "main",
    );
    if (main === undefined) return;
    const projectReadOnly =
      projectDetail.project.archived ||
      projectDetail.pendingRestores?.some((item) => item.scope === "project") ===
        true;
    const mainReadOnly =
      projectReadOnly ||
      projectDetail.modelInitializationErrors?.some(
        (item) => item.hostSessionId === main.hostSessionId,
      ) === true;
    const executionReadOnly =
      projectReadOnly ||
      execution?.archived === true ||
      projectDetail.modelInitializationErrors?.some(
        (item) => item.hostSessionId === execution?.hostSessionId,
      ) === true ||
      projectDetail.pendingRestores?.some(
        (item) => item.scope === "session" && item.sessionId === execution?.id,
      ) === true;
    if (
      screen.references.mainIdentity === projectCarrierIdentity(main) &&
      (screen.references.main.readOnly === true) === mainReadOnly &&
      (screen.references.execution === undefined ||
        (execution !== undefined &&
          screen.references.executionIdentity ===
            projectCarrierIdentity(execution) &&
          (screen.references.execution.readOnly === true) ===
            executionReadOnly))
    )
      return;
    const focused = document.activeElement;
    const target =
      !(focused instanceof HTMLElement) ||
      focused === document.body ||
      focused === document.documentElement
        ? undefined
        : focused.getAttribute("contenteditable") === "true" &&
            layout.mainRegion.current?.contains(focused) === true
          ? "main"
          : focused.getAttribute("contenteditable") === "true" &&
              layout.executionRegion.current?.contains(focused) === true
            ? "execution"
            : focused;
    layout.restoreFocus.current =
      target === undefined
        ? undefined
        : {
            target,
            references: screen.references,
            epoch: viewEpoch.current,
            projectId: screen.projectId,
            navigationId: projectNavigation?.id,
          };
    // 外部 watch 更新也先让旧 Provider 卸载，不能直接释放正在渲染的引用。
    setReferenceRefresh({
      detail: projectDetail,
      ...(execution === undefined ? {} : { executionSessionId: execution.id }),
    });
    if (execution === undefined && screen.references.execution !== undefined) {
      layout.setSideView("sessions");
      layout.setVisibleConversation("main");
    }
    setScreen({ kind: "loading" });
  }, [projectDetail, referenceRefresh, screen, projectNavigation?.id]);

  useEffect(() => {
    reading.openNavigationSource();
  }, [projectNavigation, screen]);

  const selectExecution = (
    detail: ProjectDetail,
    session: ProjectSessionRecord,
    origin: "central" | "overview" = "central",
  ): void => {
    replyNavigation.current?.abort();
    if (
      screen.kind === "project" &&
      screen.projectId === detail.project.id &&
      screen.references.executionSessionId === session.id
    ) {
      layout.setVisibleConversation("execution");
      layout.setShowExecutionList(false);
      if (origin === "central") {
        layout.setOverviewOpen(false);
        layout.setSideView("sessions");
      }
      setSettingsWindow(undefined);
      layout.setFeedbackFocus(session.id);
      return;
    }
    viewEpoch.current++;
    lifecycle.setRenameDraft(undefined);
    lifecycle.setRenameNotice("");
    lifecycle.setRenameBusy(false);
    try {
      watchProject(detail);
      setScreen({
        kind: "project",
        projectId: detail.project.id,
        references: activate(detail, session.id),
      });
      layout.setVisibleConversation("execution");
      layout.setShowExecutionList(false);
      if (origin === "central") {
        layout.setOverviewOpen(false);
        layout.setSideView("sessions");
      }
      layout.setFeedbackFocus(session.id);
      setExecutionCreateOrigin(undefined);
      setSettingsWindow(undefined);
      setError(undefined);
    } catch {
      setError(t("sessions.unavailable"));
    }
  };

  const openReplySession = useCallback(
    async (target: ReplySessionLinkTarget): Promise<void> => {
      const original = layout.focusView.current;
      if (
        original.screen.kind !== "project" ||
        original.screen.projectId !== target.projectId
      )
        throw new Error(
          "Reply session target does not belong to the displayed Project",
        );
      replyNavigation.current?.abort();
      const abort = new AbortController();
      replyNavigation.current = abort;
      const epoch = viewEpoch.current;
      const assertNavigation = beginNavigation();
      const assertCurrent = (): Extract<Screen, { readonly kind: "project" }> => {
        abort.signal.throwIfAborted();
        assertNavigation();
        const current = layout.focusView.current;
        if (
          epoch !== viewEpoch.current ||
          current.screen.kind !== "project" ||
          current.screen.projectId !== target.projectId ||
          current.navigationId !== original.navigationId
        ) {
          throw new DOMException(
            "Reply session navigation was superseded or closed",
            "AbortError",
          );
        }
        return current.screen;
      };
      try {
        const before = currentProjectDetail.current;
        let fresh = await readProjectSnapshot(target.projectId, abort.signal);
        assertCurrent();
        // A watch commit during the read can supersede its carrier/lifecycle facts.
        // Read once more rather than publishing a response prepared before that commit.
        if (currentProjectDetail.current !== before) {
          const observed = currentProjectDetail.current;
          fresh = await readProjectSnapshot(target.projectId, abort.signal);
          assertCurrent();
          if (currentProjectDetail.current !== observed)
            throw new Error(
              "Project session changed while reading its current entry; retry the link",
            );
        }
        if (
          fresh.project.id !== target.projectId ||
          fresh.project.sourceLifecycle !== undefined
        )
          throw new Error("Reply Project is unavailable");
        const readable = (
          session: ProjectSessionRecord | undefined,
        ): session is ProjectSessionRecord => {
          if (
            session === undefined ||
            session.projectId !== target.projectId ||
            (session.role !== "main" && session.role !== "execution") ||
            session.hostSessionId === "" ||
            fresh.deletionResults.some((item) => item.id === session.id) ||
            fresh.unavailableSources.some(
              (item) => item.hostSessionId === session.hostSessionId,
            )
          )
            return false;
          const carrier = session.carriers?.find(
            (item) =>
              item.isCurrent && item.hostSessionId === session.hostSessionId,
          );
          return (
            session.carriers === undefined ||
            (carrier !== undefined &&
              carrier.sourceKind === "available" &&
              carrier.closed?.reason !== "retired")
          );
        };
        const session = fresh.sessions.find(
          (item) => item.id === target.sessionId,
        );
        const mains = fresh.sessions.filter(
          (item) => item.role === "main" && item.projectId === target.projectId,
        );
        const main =
          mains.length === 1 &&
          (fresh.project.mainSessionId === undefined ||
            mains[0]!.id === fresh.project.mainSessionId)
            ? mains[0]
            : undefined;
        if (
          !readable(session) ||
          !readable(main) ||
          (session.role === "main" && session.id !== main.id)
        )
          throw new Error(
            "Reply session is deleted, unavailable, or not a Project work session",
          );
        const current = assertCurrent();
        const previousExecution = fresh.sessions.find(
          (item) =>
            item.id === current.references.executionSessionId &&
            item.role === "execution",
        );
        const executionId =
          session.role === "execution"
            ? session.id
            : readable(previousExecution)
              ? previousExecution.id
              : undefined;
        // Commit only after the pure read and identity/lifecycle validation. Do not
        // enter the old openTarget path, which owns source/sidebar reset semantics.
        const references = activate(fresh, executionId);
        replyCommittedDetail.current = fresh;
        watchProject(fresh);
        setScreen((previous) =>
          previous.kind === "project" &&
          previous.projectId === fresh.project.id &&
          previous.references === references
            ? previous
            : { kind: "project", projectId: fresh.project.id, references },
        );
        layout.setVisibleConversation(session.role);
        layout.setShowExecutionList(false);
        layout.executionListFocus.current = false;
        layout.restoreFocus.current = undefined;
        layout.setFeedbackFocus({ sessionId: session.id, target: "region" });
      } finally {
        if (replyNavigation.current === abort)
          replyNavigation.current = undefined;
      }
    },
    [readProjectSnapshot, beginNavigation, activate, watchProject],
  );

  return {
    replyCommittedDetail,
    selectExecution,
    openReplySession,
  };
}
