import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import type { ProjectDetail, ProjectRecord } from "../../public-types.ts";
import type { ProjectsPanelActions } from "../controller.ts";
import {
  confirmedCreatedMain,
  type ProjectListReadState,
  type ProjectWorkspaceError,
} from "../list/ProjectListScreen.tsx";
import { creationError } from "../sessions/ExecutionSessionsView.tsx";
import type { Screen, useWorkspaceLayout } from "./useWorkspaceLayout.ts";
import type {
  ReferenceRefreshRequest,
  useProjectLifecycleDialogs,
} from "./useProjectLifecycleDialogs.ts";

type Translate = PropsLocale<"projects">["t"];

export interface SettingsWindowState {
  readonly page?: "general" | "memory" | "execution" | "usage";
  readonly sessionId?: string;
  readonly memoryId?: string;
  readonly nameEditing?: boolean;
}

export function useProjectListNavigation({
  projectDetail,
  listRead,
  setListRead,
  setScreen,
  setSettingsWindow,
  setReferenceRefresh,
  busy,
  setBusy,
  setError,
  setWarning,
  viewEpoch,
  replyNavigation,
  layout,
  lifecycle,
  resetSide,
  listProjects,
  getProject,
  createProject,
  activate,
  watchProject,
  release,
  t,
}: {
  readonly projectDetail: ProjectDetail | undefined;
  readonly listRead: ProjectListReadState;
  readonly setListRead: Dispatch<SetStateAction<ProjectListReadState>>;
  readonly setScreen: Dispatch<SetStateAction<Screen>>;
  readonly setSettingsWindow: Dispatch<
    SetStateAction<SettingsWindowState | undefined>
  >;
  readonly setReferenceRefresh: Dispatch<
    SetStateAction<ReferenceRefreshRequest | undefined>
  >;
  readonly busy: boolean;
  readonly setBusy: Dispatch<SetStateAction<boolean>>;
  readonly setError: Dispatch<SetStateAction<string | undefined>>;
  readonly setWarning: Dispatch<SetStateAction<string | undefined>>;
  readonly viewEpoch: MutableRefObject<number>;
  readonly replyNavigation: MutableRefObject<AbortController | undefined>;
  readonly layout: ReturnType<typeof useWorkspaceLayout>;
  readonly lifecycle: ReturnType<typeof useProjectLifecycleDialogs>;
  readonly resetSide: () => void;
  readonly listProjects: ProjectsPanelActions["listProjects"];
  readonly getProject: ProjectsPanelActions["getProject"];
  readonly createProject: ProjectsPanelActions["createProject"];
  readonly activate: ProjectsPanelActions["activate"];
  readonly watchProject: ProjectsPanelActions["watchProject"];
  readonly release: ProjectsPanelActions["release"];
  readonly t: Translate;
}) {
  const listReadOwner = useRef(listProjects);
  listReadOwner.current = listProjects;
  const currentListRead: ProjectListReadState =
    listRead.owner === listProjects
      ? listRead
      : { owner: listProjects, request: 0, loading: true, failed: false };

  const [showCreate, setShowCreate] = useState(false);
  const [listActionProjectId, setListActionProjectId] = useState<string>();
  const [showArchivedProjects, setShowArchivedProjects] = useState(false);
  const [projectNameQuery, setProjectNameQuery] = useState("");
  const [projectWorkspaceError, setProjectWorkspaceError] =
    useState<ProjectWorkspaceError>();
  const [projectCreationErrorDetails, setProjectCreationErrorDetails] =
    useState<string>();

  const refreshList = async (): Promise<void> => {
    const owner = listProjects;
    if (listReadOwner.current !== owner) return;
    const epoch = ++viewEpoch.current;
    setBusy(true);
    setError(undefined);
    setWarning(undefined);
    lifecycle.clearLifecycleFeedback();
    setScreen({ kind: "list" });
    setListRead((current) => ({
      owner,
      request: epoch,
      loading: true,
      failed: current.owner === owner && current.failed,
      ...(current.owner === owner && current.projects !== undefined
        ? { projects: current.projects }
        : {}),
    }));
    try {
      const projects = await owner();
      if (viewEpoch.current !== epoch || listReadOwner.current !== owner)
        return;
      setListRead({
        owner,
        request: epoch,
        projects,
        loading: false,
        failed: false,
      });
    } catch {
      if (viewEpoch.current !== epoch || listReadOwner.current !== owner)
        return;
      setListRead((current) =>
        current.owner !== owner || current.request !== epoch
          ? current
          : { ...current, loading: false, failed: true },
      );
    } finally {
      // Superseded reads release only their own pending marker, never a newer
      // list request or the operation/navigation that superseded them.
      if (listReadOwner.current === owner)
        setListRead((current) =>
          current.owner !== owner || current.request !== epoch || !current.loading
            ? current
            : { ...current, loading: false },
        );
      if (viewEpoch.current === epoch && listReadOwner.current === owner)
        setBusy(false);
    }
  };

  useEffect(() => {
    void refreshList();
  }, [listProjects]);

  useEffect(() => {
    if (projectDetail === undefined) return;
    setListRead((current) =>
      current.owner !== listProjects ||
      !current.projects?.some(
        (project) =>
          project.id === projectDetail.project.id &&
          project !== projectDetail.project,
      )
        ? current
        : {
            ...current,
            projects: current.projects.map((project) =>
              project.id === projectDetail.project.id
                ? projectDetail.project
                : project,
            ),
          },
    );
  }, [projectDetail, listProjects]);

  const openProject = async (
    projectId: ProjectRecord["id"],
    executionSessionId?: string,
  ): Promise<void> => {
    replyNavigation.current?.abort();
    const epoch = ++viewEpoch.current;
    setBusy(true);
    setError(undefined);
    setWarning(undefined);
    lifecycle.clearLifecycleFeedback();
    try {
      const detail = await getProject(projectId);
      if (viewEpoch.current !== epoch) return;
      watchProject(detail);
      if (detail.project.sourceLifecycle !== undefined) {
        setScreen({ kind: "deletion", projectId });
        resetSide();
        setSettingsWindow(undefined);
        return;
      }
      setScreen({
        kind: "project",
        projectId: detail.project.id,
        references: activate(detail, executionSessionId),
      });
      layout.setOverviewOpen(false);
      resetSide();
      layout.setVisibleConversation(
        executionSessionId === undefined ? "main" : "execution",
      );
      setSettingsWindow(undefined);
    } catch {
      if (viewEpoch.current === epoch) setError(t("project.error"));
    } finally {
      if (viewEpoch.current === epoch) setBusy(false);
    }
  };

  const openProjectListAction = async (
    project: ProjectRecord,
    action: "rename" | "archive" | "restore" | "delete",
  ): Promise<void> => {
    if (busy || lifecycle.lifecycleOperation.current !== undefined) return;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined;
    const epoch = ++viewEpoch.current;
    setBusy(true);
    setError(undefined);
    lifecycle.clearLifecycleFeedback();
    try {
      // Reading and watching the real object supplies current revisions without
      // activating any conversation, restoring work, or consuming pending work.
      const detail = await getProject(project.id);
      if (epoch !== viewEpoch.current || opener?.isConnected === false) return;
      if (
        detail.project.id !== project.id ||
        detail.project.sourceLifecycle !== undefined
      )
        throw new Error(t("project.error"));
      watchProject(detail);
      setListActionProjectId(project.id);
      if (action === "rename")
        setSettingsWindow({ page: "general", nameEditing: true });
      else if (action === "delete")
        lifecycle.setDeletionConfirmation({
          kind: "project",
          projectId: detail.project.id,
          name: detail.project.name,
          expectedRevision: detail.project.revision,
        });
      else if (action === "restore") {
        void lifecycle.changeProjectLifecycle("restore", detail);
      } else if (
        detail.pendingRestores?.some((item) => item.scope === "project")
      )
        setError(t("p3.history.projectRestoreRequired"));
      else
        lifecycle.setArchiveConfirmation({
          kind: "project",
          projectId: detail.project.id,
          name: detail.project.name,
        });
    } catch (error) {
      console.error("[dsh-projects] project action failed", error);
      if (epoch === viewEpoch.current) setError(t("project.error"));
    } finally {
      if (epoch === viewEpoch.current) setBusy(false);
    }
  };

  const createProjectFromForm = async (input: {
    readonly name: string;
    readonly instructions: string;
    readonly workspace: string;
  }): Promise<void> => {
    if (input.name.trim() === "") {
      setError(t("create.error"));
      return;
    }
    const epoch = ++viewEpoch.current;
    setBusy(true);
    setError(undefined);
    setProjectWorkspaceError(undefined);
    setProjectCreationErrorDetails(undefined);
    setWarning(undefined);
    lifecycle.clearLifecycleFeedback();
    let savedProject: ProjectRecord | undefined;
    let creationWarning: string | undefined;
    try {
      const created = await createProject({
        name: input.name.trim(),
        ...(input.instructions === ""
          ? {}
          : { instructions: input.instructions }),
        ...(input.workspace.trim() === ""
          ? {}
          : { workspace: { path: input.workspace.trim() } }),
      });
      if (viewEpoch.current !== epoch) return;
      const detail = created.detail;
      savedProject = detail.project;
      creationWarning =
        created.warning?.trim() === "" ? undefined : created.warning;
      // RPC success may be partial; preserve the saved object and keep the raw reason in diagnostics.
      if (creationWarning !== undefined)
        console.warn(
          "[dsh-projects] project main creation incomplete",
          creationWarning,
        );
      setListRead((current) =>
        current.owner !== listProjects
          ? current
          : {
              ...current,
              projects: [
                detail.project,
                ...(current.projects ?? []).filter(
                  (project) => project.id !== detail.project.id,
                ),
              ],
            },
      );
      setWarning(
        creationWarning === undefined ? undefined : t("create.mainUnavailable"),
      );
      setShowCreate(false);
      if (confirmedCreatedMain(detail) === undefined) {
        if (creationWarning === undefined)
          setWarning(t("create.mainUnavailable"));
        return;
      }
      const references = activate(detail);
      watchProject(detail);
      setScreen({ kind: "project", projectId: detail.project.id, references });
      layout.setOverviewOpen(false);
      resetSide();
      setSettingsWindow(undefined);
    } catch (error) {
      if (viewEpoch.current === epoch) {
        if (savedProject === undefined) {
          const failure = creationError(error);
          if (failure.code === "projects/invalid-workspace") {
            const reason =
              failure.details !== null &&
              typeof failure.details === "object" &&
              "reason" in failure.details
                ? failure.details.reason
                : undefined;
            setProjectWorkspaceError({
              reason:
                reason === "absolute-required" ||
                reason === "not-found" ||
                reason === "not-directory"
                  ? reason
                  : "unreadable",
              message: failure.message,
              details: failure.details,
            });
          } else {
            const rejected =
              failure.code !== undefined &&
              [
                "gateway/bad-request",
                "projects/not-ready",
                "projects/closing",
                "projects/create-rejected",
              ].includes(failure.code);
            setError(rejected ? t("create.error") : t("create.unconfirmed"));
            setProjectCreationErrorDetails(
              [
                failure.message,
                failure.code,
                failure.details === undefined
                  ? undefined
                  : JSON.stringify(failure.details, null, 2),
              ]
                .filter((value) => value !== undefined)
                .join("\n"),
            );
          }
        } else setWarning(t("create.mainUnavailable"));
      }
    } finally {
      if (viewEpoch.current === epoch) setBusy(false);
    }
  };

  const returnToList = (): void => {
    replyNavigation.current?.abort();
    viewEpoch.current++;
    release();
    setReferenceRefresh(undefined);
    setScreen({ kind: "loading" });
    setWarning(undefined);
    lifecycle.clearLifecycleFeedback();
    layout.setOverviewOpen(false);
    resetSide();
    setSettingsWindow(undefined);
    void refreshList();
  };

  const readProjectForSettings = async (
    projectId: string,
  ): Promise<ProjectDetail> => {
    const epoch = viewEpoch.current;
    const fresh = await getProject(projectId);
    if (fresh.project.id !== projectId)
      throw new Error("Project settings read returned a different project");
    if (viewEpoch.current === epoch) watchProject(fresh);
    return fresh;
  };

  const openCreateDialog = (): void => {
    setError(undefined);
    setProjectWorkspaceError(undefined);
    setProjectCreationErrorDetails(undefined);
    setShowCreate(true);
  };

  return {
    currentListRead,
    showCreate,
    setShowCreate,
    openCreateDialog,
    listActionProjectId,
    showArchivedProjects,
    setShowArchivedProjects,
    projectNameQuery,
    setProjectNameQuery,
    projectWorkspaceError,
    setProjectWorkspaceError,
    projectCreationErrorDetails,
    refreshList,
    openProject,
    openProjectListAction,
    createProjectFromForm,
    returnToList,
    readProjectForSettings,
  };
}
