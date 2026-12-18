import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import type {
  ProjectDetail,
  ProjectLifecycleActionResult,
  ProjectSessionDeletionResult,
  ProjectSessionRecord,
} from "../../public-types.ts";
import type { ProjectWatchInterruption, ProjectsPanelActions } from "../controller.ts";
import type { DeletionTarget } from "../SessionDeletionResults.tsx";
import type { ProjectListReadState } from "../list/ProjectListScreen.tsx";
import type { Screen, SideView } from "./useWorkspaceLayout.ts";

type Translate = PropsLocale<"projects">["t"];

export interface RenameDraft {
  readonly projectId: string;
  readonly sessionId: string;
  readonly expectedRevision: number;
  readonly title: string;
}

export interface ArchiveConfirmation {
  readonly kind: "project" | "execution";
  readonly projectId: string;
  readonly sessionId?: string;
  readonly name: string;
}

export interface ReferenceRefreshRequest {
  readonly detail: ProjectDetail;
  readonly epoch?: number;
  readonly navigationId?: number;
  readonly executionSessionId?: ProjectSessionRecord["id"] | undefined;
}

export function useProjectLifecycleDialogs({
  screen,
  setScreen,
  projectDetail,
  projectWatchInterruption,
  viewEpoch,
  listProjects,
  getProject,
  setListRead,
  activate,
  watchProject,
  release,
  refreshList,
  resetSide,
  setOverviewOpen,
  setSideView,
  setSettingsWindow,
  setReferenceRefresh,
  setExecutionCreateOrigin,
  setError,
  setWarning,
  renameExecutionSession,
  executionLifecycle,
  projectLifecycle,
  deleteExecutionSession,
  deleteProject,
  t,
}: {
  readonly screen: Screen;
  readonly setScreen: Dispatch<SetStateAction<Screen>>;
  readonly projectDetail: ProjectDetail | undefined;
  readonly projectWatchInterruption?: ProjectWatchInterruption | undefined;
  readonly viewEpoch: MutableRefObject<number>;
  readonly listProjects: ProjectsPanelActions["listProjects"];
  readonly getProject?:
    | ((
        projectId: ProjectDetail["project"]["id"],
        signal?: AbortSignal,
      ) => Promise<ProjectDetail>)
    | undefined;
  readonly setListRead: Dispatch<SetStateAction<ProjectListReadState>>;
  readonly activate: ProjectsPanelActions["activate"];
  readonly watchProject: ProjectsPanelActions["watchProject"];
  readonly release: ProjectsPanelActions["release"];
  readonly refreshList: () => Promise<void>;
  readonly resetSide: () => void;
  readonly setOverviewOpen: Dispatch<SetStateAction<boolean>>;
  readonly setSideView: Dispatch<SetStateAction<SideView>>;
  readonly setSettingsWindow: (value: undefined) => void;
  readonly setReferenceRefresh: Dispatch<
    SetStateAction<ReferenceRefreshRequest | undefined>
  >;
  readonly setExecutionCreateOrigin: Dispatch<
    SetStateAction<"central" | "overview" | undefined>
  >;
  readonly setError: Dispatch<SetStateAction<string | undefined>>;
  readonly setWarning: Dispatch<SetStateAction<string | undefined>>;
  readonly renameExecutionSession: ProjectsPanelActions["renameExecutionSession"];
  readonly executionLifecycle: ProjectsPanelActions["executionLifecycle"];
  readonly projectLifecycle: ProjectsPanelActions["projectLifecycle"];
  readonly deleteExecutionSession: ProjectsPanelActions["deleteExecutionSession"];
  readonly deleteProject: ProjectsPanelActions["deleteProject"];
  readonly t: Translate;
}) {
  const [renameDraft, setRenameDraftState] = useState<RenameDraft>();
  const renameDraftRef = useRef<RenameDraft | undefined>(undefined);
  renameDraftRef.current = renameDraft;
  // Resolve functional updaters synchronously so controlled inputs reading event.target.value
  // inside an updater capture the live DOM value before React's restoreStateIfNeeded runs.
  const setRenameDraft: Dispatch<SetStateAction<RenameDraft | undefined>> =
    useCallback((next) => {
      const resolved =
        typeof next === "function" ? next(renameDraftRef.current) : next;
      renameDraftRef.current = resolved;
      setRenameDraftState(resolved);
    }, []);
  const [renameBusy, setRenameBusy] = useState(false);
  const renameOperation = useRef<symbol | undefined>(undefined);
  const [renameNotice, setRenameNotice] = useState("");
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const lifecycleOperation = useRef<symbol | undefined>(undefined);
  const [deletionConfirmation, setDeletionConfirmation] =
    useState<DeletionTarget>();
  const [archiveConfirmation, setArchiveConfirmation] =
    useState<ArchiveConfirmation>();
  const [pendingDeletion, setPendingDeletion] = useState<DeletionTarget>();
  const [lifecycleNotice, setLifecycleNotice] = useState<string>();
  const [projectLifecycleResult, setProjectLifecycleResult] = useState<
    Pick<ProjectLifecycleActionResult, "stage" | "sessions"> | undefined
  >();

  useEffect(
    () => () => {
      lifecycleOperation.current = undefined;
      renameOperation.current = undefined;
    },
    [],
  );

  const finishRename = (operation: symbol | undefined): void => {
    if (operation === undefined || renameOperation.current !== operation)
      return;
    renameOperation.current = undefined;
    setRenameBusy(false);
  };

  const finishLifecycle = (operation: symbol | undefined): void => {
    if (operation === undefined || lifecycleOperation.current !== operation)
      return;
    lifecycleOperation.current = undefined;
    setLifecycleBusy(false);
  };

  const removeDeletedFromListRead = (projectId: string): void => {
    setListRead((current) =>
      current.owner !== listProjects || current.projects === undefined
        ? current
        : {
            ...current,
            projects: current.projects.filter(
              (project) => project.id !== projectId,
            ),
          },
    );
  };

  const completeDeletedProjectReturn = async (
    projectId: string,
    notice?: string,
  ): Promise<void> => {
    removeDeletedFromListRead(projectId);
    release();
    resetLifecycleDialogs();
    clearLifecycleFeedback();
    resetSide();
    setSettingsWindow(undefined);
    const expectedEpoch = viewEpoch.current + 1;
    await refreshList();
    if (notice !== undefined && viewEpoch.current === expectedEpoch) {
      setLifecycleNotice(notice);
    }
  };

  // 先提交无聊天的结果视图，卸载旧 Provider 后才调用可能使来源失效的删除动作。
  useEffect(() => {
    if (pendingDeletion === undefined) return;
    const target = pendingDeletion;
    const epoch = viewEpoch.current;
    const operation = lifecycleOperation.current;
    setPendingDeletion(undefined);
    void (async () => {
      try {
        const result =
          target.kind === "project"
            ? await deleteProject({
                projectId: target.projectId,
                expectedRevision: target.expectedRevision,
              })
            : await deleteExecutionSession({
                projectId: target.projectId,
                sessionId: target.sessionId,
                expectedRevision: target.expectedRevision,
              });
        if (result.detail.project.sourceLifecycle?.kind === "deleted") {
          removeDeletedFromListRead(target.projectId);
          if (viewEpoch.current !== epoch) return;
          await completeDeletedProjectReturn(target.projectId, result.message);
          return;
        }
        if (viewEpoch.current !== epoch) return;
        watchProject(result.detail);
        if (result.detail.project.sourceLifecycle === undefined) {
          setScreen({
            kind: "project",
            projectId: target.projectId,
            references: activate(result.detail),
          });
          setOverviewOpen(target.kind === "execution");
          setSideView("sessions");
        }
        if (result.kind === "deleted") setLifecycleNotice(result.message);
        else setError(result.message);
      } catch (error: unknown) {
        console.error("[dsh-projects] deletion failed", error);
        if (viewEpoch.current === epoch) setError(t("deletion.error"));
      } finally {
        finishLifecycle(operation);
      }
    })();
  }, [pendingDeletion]);

  useEffect(() => {
    if (
      projectDetail?.project.sourceLifecycle?.kind !== "deleted" ||
      (screen.kind !== "project" && screen.kind !== "deletion") ||
      screen.projectId !== projectDetail.project.id
    )
      return;
    const deletedProjectId = projectDetail.project.id;
    if (!lifecycleBusy) {
      void completeDeletedProjectReturn(deletedProjectId);
      return;
    }
    // Watch already confirmed durable deletion on disk; if the RPC response lags or drops,
    // fall back to returning to the refreshed list instead of trapping the user on the result screen.
    const timer = setTimeout(() => {
      lifecycleOperation.current = undefined;
      setLifecycleBusy(false);
      void completeDeletedProjectReturn(
        deletedProjectId,
        t("project.deletion.deleted"),
      );
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [projectDetail, lifecycleBusy, screen]);

  useEffect(() => {
    if (
      screen.kind !== "deletion" ||
      projectDetail !== undefined ||
      lifecycleBusy
    )
      return;
    void refreshList();
  }, [screen.kind, projectDetail, lifecycleBusy]);

  // Read-only reconciliation when a project is already confirmed mid-deletion ("deleting")
  // and either the watch stream dropped or the RPC failed/settled before terminal confirmation.
  // Never retries deleteProject; only reads current store status via getProject.
  useEffect(() => {
    if (
      getProject === undefined ||
      screen.kind !== "deletion" ||
      projectDetail?.project.id !== screen.projectId ||
      projectDetail.project.sourceLifecycle?.kind !== "deleting"
    )
      return;
    const watchDropped =
      projectWatchInterruption?.projectId === screen.projectId;
    if (lifecycleBusy && !watchDropped) return;
    const projectId = screen.projectId;
    const epoch = viewEpoch.current;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      try {
        const fresh = await getProject(projectId, abort.signal);
        if (abort.signal.aborted || viewEpoch.current !== epoch) return;
        if (fresh.project.sourceLifecycle?.kind === "deleted") {
          lifecycleOperation.current = undefined;
          setLifecycleBusy(false);
          await completeDeletedProjectReturn(
            projectId,
            t("project.deletion.deleted"),
          );
          return;
        }
        watchProject(fresh);
        if (fresh.project.sourceLifecycle?.kind === "deleting") {
          timer = setTimeout(() => {
            void poll();
          }, 2000);
        }
      } catch {
        if (!abort.signal.aborted && viewEpoch.current === epoch) {
          timer = setTimeout(() => {
            void poll();
          }, 2000);
        }
      }
    };
    timer = setTimeout(() => {
      void poll();
    }, 2000);
    return () => {
      abort.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [
    getProject,
    screen,
    projectDetail?.project.id,
    projectDetail?.project.sourceLifecycle?.kind,
    projectWatchInterruption?.projectId,
    lifecycleBusy,
  ]);

  const beginDeletion = (target: DeletionTarget): void => {
    if (lifecycleOperation.current !== undefined) return;
    lifecycleOperation.current = Symbol();
    setLifecycleBusy(true);
    setError(undefined);
    setLifecycleNotice(undefined);
    setProjectLifecycleResult(undefined);
    setSettingsWindow(undefined);
    resetLifecycleDialogs();
    resetSide();
    setReferenceRefresh(undefined);
    setScreen({ kind: "deletion", projectId: target.projectId });
    setPendingDeletion(target);
  };

  const continueExecutionDeletion = (
    result: ProjectSessionDeletionResult,
  ): void => {
    beginDeletion({
      kind: "execution",
      projectId: result.projectId,
      sessionId: result.id,
      name: result.title,
      expectedRevision: result.revision,
    });
  };

  const saveExecutionName = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (
      renameDraft === undefined ||
      renameBusy ||
      renameOperation.current !== undefined
    )
      return;
    const title = renameDraft.title.trim();
    if (title === "") {
      setRenameNotice(t("p5.panel.executionNameRequired"));
      return;
    }
    const epoch = viewEpoch.current;
    const operation = Symbol();
    renameOperation.current = operation;
    setRenameBusy(true);
    setRenameNotice("");
    try {
      const result = await renameExecutionSession({ ...renameDraft, title });
      if (epoch !== viewEpoch.current || renameOperation.current !== operation)
        return;
      watchProject(result.detail);
      setRenameNotice(result.message);
      if (result.kind === "renamed") {
        setRenameDraft(undefined);
        setRenameNotice("");
        setLifecycleNotice(result.message);
      } else {
        const current = result.detail.sessions.find(
          (item) => item.id === renameDraft.sessionId,
        );
        if (current !== undefined)
          setRenameDraft((previous) =>
            previous === undefined
              ? undefined
              : { ...previous, expectedRevision: current.revision },
          );
      }
    } catch (error) {
      console.error("[dsh-projects] session rename failed", error);
      if (epoch === viewEpoch.current && renameOperation.current === operation)
        setRenameNotice(t("p5.panel.nameSaveUnconfirmed"));
    } finally {
      finishRename(operation);
    }
  };

  const changeLifecycle = async (
    action: "archive" | "restore",
    targetSessionId?: string,
  ): Promise<void> => {
    if (
      screen.kind !== "project" ||
      projectDetail?.project.id !== screen.projectId ||
      lifecycleOperation.current !== undefined
    )
      return;
    const sessionId = targetSessionId ?? screen.references.executionSessionId;
    if (
      sessionId === undefined ||
      !projectDetail.sessions.some(
        (session) => session.id === sessionId && session.role === "execution",
      )
    )
      return;
    const epoch = viewEpoch.current;
    const operation = Symbol();
    lifecycleOperation.current = operation;
    setLifecycleBusy(true);
    setError(undefined);
    setWarning(undefined);
    setLifecycleNotice(undefined);
    setProjectLifecycleResult(undefined);
    try {
      const result = await executionLifecycle({
        projectId: screen.projectId,
        sessionId,
        action,
      });
      if (viewEpoch.current !== epoch) return;
      watchProject(result.detail);
      // The existing detail effect refreshes a changed visible binding. A list action
      // must not select its target or replace either unrelated conversation owner.
      if (result.kind === "failed") setError(result.message);
      else setLifecycleNotice(result.message);
    } catch (error) {
      console.error("[dsh-projects] session lifecycle update failed", error);
      if (viewEpoch.current === epoch)
        setError(t("p5.panel.stateUnreadableCompletionUnconfirmed"));
    } finally {
      finishLifecycle(operation);
    }
  };

  const changeProjectLifecycle = async (
    action: "archive" | "restore",
    targetDetail?: ProjectDetail,
  ): Promise<void> => {
    const projectId =
      targetDetail?.project.id ??
      (screen.kind === "project" ? screen.projectId : undefined);
    if (
      projectId === undefined ||
      (targetDetail ?? projectDetail)?.project.id !== projectId ||
      lifecycleOperation.current !== undefined
    )
      return;
    const epoch = viewEpoch.current;
    const operation = Symbol();
    lifecycleOperation.current = operation;
    setLifecycleBusy(true);
    setError(undefined);
    setWarning(undefined);
    setLifecycleNotice(undefined);
    setProjectLifecycleResult(undefined);
    try {
      const result = await projectLifecycle({ projectId, action });
      if (viewEpoch.current !== epoch) return;
      watchProject(result.detail);
      if (
        screen.kind === "project" &&
        (result.kind === "archived" || result.kind === "restored")
      ) {
        // 先卸载旧会话视图，再替换 normal/readonly 引用，避免已释放引用短暂留在 Provider 中。
        setReferenceRefresh({
          detail: result.detail,
          executionSessionId: screen.references.executionSessionId,
        });
        setScreen({ kind: "loading" });
      }
      setExecutionCreateOrigin(undefined);
      setProjectLifecycleResult({
        stage: result.stage,
        sessions: result.sessions,
      });
      if (result.kind === "failed") setError(result.message);
      else setLifecycleNotice(result.message);
    } catch (error) {
      console.error("[dsh-projects] project lifecycle update failed", error);
      if (viewEpoch.current === epoch)
        setError(t("p5.panel.projectStateUnreadableCompletionUnconfirmed"));
    } finally {
      finishLifecycle(operation);
    }
  };

  const resetLifecycleDialogs = (): void => {
    renameOperation.current = undefined;
    setRenameDraft(undefined);
    setRenameNotice("");
    setRenameBusy(false);
    setDeletionConfirmation(undefined);
    setArchiveConfirmation(undefined);
  };

  const clearLifecycleFeedback = (): void => {
    setLifecycleNotice(undefined);
    setProjectLifecycleResult(undefined);
  };

  return {
    renameDraft,
    setRenameDraft,
    renameBusy,
    setRenameBusy,
    renameNotice,
    setRenameNotice,
    lifecycleBusy,
    lifecycleOperation,
    deletionConfirmation,
    setDeletionConfirmation,
    archiveConfirmation,
    setArchiveConfirmation,
    lifecycleNotice,
    projectLifecycleResult,
    beginDeletion,
    continueExecutionDeletion,
    saveExecutionName,
    changeLifecycle,
    changeProjectLifecycle,
    resetLifecycleDialogs,
    clearLifecycleFeedback,
  };
}
