import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import type {
  ProjectDetail,
  ProjectLifecycleActionResult,
  ProjectSessionDeletionResult,
  ProjectSessionRecord,
} from "../../public-types.ts";
import type { ProjectsPanelActions } from "../controller.ts";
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
  viewEpoch,
  listProjects,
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
  readonly viewEpoch: MutableRefObject<number>;
  readonly listProjects: ProjectsPanelActions["listProjects"];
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
  const [renameDraft, setRenameDraft] = useState<RenameDraft>();
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameNotice, setRenameNotice] = useState("");
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const lifecycleOperation = useRef<symbol>();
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
    },
    [],
  );

  const finishLifecycle = (operation: symbol | undefined): void => {
    if (operation === undefined || lifecycleOperation.current !== operation)
      return;
    lifecycleOperation.current = undefined;
    setLifecycleBusy(false);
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
        if (viewEpoch.current !== epoch) return;
        if (result.detail.project.sourceLifecycle?.kind === "deleted") {
          setListRead((current) =>
            current.owner !== listProjects || current.projects === undefined
              ? current
              : {
                  ...current,
                  projects: current.projects.filter(
                    (project) => project.id !== target.projectId,
                  ),
                },
          );
          release();
          await refreshList();
          setLifecycleNotice(result.message);
          return;
        }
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
      lifecycleBusy ||
      (screen.kind !== "project" && screen.kind !== "deletion") ||
      screen.projectId !== projectDetail.project.id
    )
      return;
    release();
    resetSide();
    setSettingsWindow(undefined);
    void refreshList();
  }, [projectDetail, lifecycleBusy, screen]);

  const beginDeletion = (target: DeletionTarget): void => {
    if (lifecycleOperation.current !== undefined) return;
    lifecycleOperation.current = Symbol();
    setLifecycleBusy(true);
    setError(undefined);
    setLifecycleNotice(undefined);
    setProjectLifecycleResult(undefined);
    setSettingsWindow(undefined);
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
    if (renameDraft === undefined || renameBusy) return;
    const title = renameDraft.title.trim();
    if (title === "") {
      setRenameNotice(t("p5.panel.executionNameRequired"));
      return;
    }
    const epoch = viewEpoch.current;
    setRenameBusy(true);
    setRenameNotice("");
    try {
      const result = await renameExecutionSession({ ...renameDraft, title });
      if (epoch !== viewEpoch.current) return;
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
      if (epoch === viewEpoch.current)
        setRenameNotice(t("p5.panel.nameSaveUnconfirmed"));
    } finally {
      if (epoch === viewEpoch.current) setRenameBusy(false);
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
