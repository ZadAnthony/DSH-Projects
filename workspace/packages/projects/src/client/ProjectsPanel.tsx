import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type {
  InjectFace,
  PropsLocale,
  PropsRenderSlots,
  PropsRuntime,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import type { ProjectDetail } from "../public-types.ts";
import type { NativeEventSource } from "../shared/source-types.ts";
import type {
  ProjectPanelReference,
  ProjectsPanelActions,
} from "./controller.ts";
import { Button, ErrorBoundary, LoadingState } from "./ui/index.ts";
import {
  ProjectListScreen,
  type ProjectListReadState,
} from "./list/ProjectListScreen.tsx";
import {
  useWorkspaceLayout,
  type Screen,
} from "./hooks/useWorkspaceLayout.ts";
import { useProjectReadingState } from "./hooks/useProjectReadingState.ts";
import {
  useProjectLifecycleDialogs,
  type ReferenceRefreshRequest,
} from "./hooks/useProjectLifecycleDialogs.ts";
import { useExecutionCreation } from "./hooks/useExecutionCreation.ts";
import {
  useProjectListLoader,
  useProjectListNavigation,
  type SettingsWindowState,
} from "./hooks/useProjectListNavigation.ts";
import { useProjectNavigationEffects } from "./hooks/useProjectNavigationEffects.ts";
import {
  ProjectDeletionScreen,
  ProjectOperationDialogs,
} from "./workspace/ProjectOperationDialogs.tsx";
import {
  ProjectWorkspaceShell,
  type ScheduleWindowState,
} from "./workspace/ProjectWorkspaceShell.tsx";

export { EmbeddedConversation } from "./workspace/EmbeddedConversation.tsx";

type ProjectPanelProps = PropsRuntime<"main"> &
  PropsRenderSlots<
    | "projects.main.conversation"
    | "projects.execution.conversation"
    | "projects.main.model"
  > &
  PropsLocale<"projects"> &
  InjectFace<ProjectsPanelActions> & {
    readonly onToggleGlobalSidebar?: () => void;
    readonly pickWorkspaceDirectory?: () => Promise<string | null>;
    readonly renderMainModelControl?: (
      reference: ProjectPanelReference,
    ) => ReactNode;
    readonly renderSourceConversation?: (
      detail: ProjectDetail,
      source: NativeEventSource,
      options: { readonly readOnly: true },
    ) => ReactNode;
    readonly renderConversation?: (
      reference: ProjectPanelReference,
      options: {
        readonly readOnly: boolean;
        readonly projectName?: string;
        readonly visible?: boolean;
        readonly focus?:
          | {
              readonly id: number;
              readonly eventSeq: number;
              readonly messageId?: string | undefined;
            }
          | undefined;
      },
    ) => ReactNode;
  };

const noopUnsubscribe = () => {};
const subscribeDisconnectedNoop = () => noopUnsubscribe;
const getDisconnectedFalse = () => false;

/** Projects main panel: native chats, project-local navigation, and read-only module surfaces. */
export function ProjectsPanel(props: ProjectPanelProps): ReactNode {
  const {
    listProjects,
    getProject,
    createProject,
    activate,
    watchProject,
    release,
    t,
  } = props;
  const projectDetail = props.useProjectDetail((detail) => detail);
  const projectWatchInterruption = props.useProjectWatchInterruption(
    (value) => value,
  );
  const memoryWatchDisconnected = useSyncExternalStore(
    props.memoryWatchDisconnected?.subscribe ?? subscribeDisconnectedNoop,
    props.memoryWatchDisconnected?.getSnapshot ?? getDisconnectedFalse,
    getDisconnectedFalse,
  );
  const projectNavigation = props.useProjectNavigation(
    (navigation) => navigation,
  );
  const conversationFileRequest = props.useProjectFileRequest(
    (request) => request,
  );

  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [listRead, setListRead] = useState<ProjectListReadState>({
    owner: listProjects,
    request: 0,
    loading: true,
    failed: false,
  });
  const [settingsWindow, setSettingsWindow] = useState<SettingsWindowState>();
  const [scheduleWindow, setScheduleWindow] = useState<ScheduleWindowState>();
  const [scheduleCloseConfirmation, setScheduleCloseConfirmation] =
    useState(false);
  const scheduleDirty = useRef(false);
  const [scheduleViewRevision, setScheduleViewRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [warning, setWarning] = useState<string>();
  const [referenceRefresh, setReferenceRefresh] =
    useState<ReferenceRefreshRequest>();

  const viewEpoch = useRef(0);
  const replyNavigation = useRef<AbortController | undefined>(undefined);

  const layout = useWorkspaceLayout({
    screen,
    projectDetail,
    projectNavigation,
    viewEpoch,
    replyNavigation,
    focusConversationInput: props.focusConversationInput,
  });

  const reading = useProjectReadingState({
    screen,
    projectDetail,
    projectNavigation,
    conversationFileRequest,
    viewEpoch,
    layout,
    setError,
    libraryActions: props.libraryActions,
    readProjectSource: props.readProjectSource,
    readHistory: props.readHistory,
    overviewSource: props.overviewSource,
    locateProjectSource: props.locateProjectSource,
    dismissConversationFile: props.dismissConversationFile,
    returnToFileConversation: props.returnToFileConversation,
    t,
  });

  const execution = useExecutionCreation({
    screen,
    setScreen,
    projectDetail,
    busy,
    setBusy,
    setError,
    viewEpoch,
    createExecutionSession: props.createExecutionSession,
    getProject,
    watchProject,
    activate,
    layout,
    setSettingsWindow,
  });

  const resetWorkspaceSide = (): void => {
    reading.resetReadingState();
    setScheduleWindow(undefined);
    setScheduleCloseConfirmation(false);
    layout.resetLayoutSide();
    execution.setExecutionCreateOrigin(undefined);
  };

  const listLoader = useProjectListLoader({
    listProjects,
    listRead,
    setListRead,
    setScreen,
    setBusy,
    setError,
    setWarning,
    viewEpoch,
  });

  const lifecycle = useProjectLifecycleDialogs({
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
    refreshList: () => listLoader.loadProjectList(),
    resetSide: resetWorkspaceSide,
    setOverviewOpen: layout.setOverviewOpen,
    setSideView: layout.setSideView,
    setSettingsWindow,
    setReferenceRefresh,
    setExecutionCreateOrigin: execution.setExecutionCreateOrigin,
    setError,
    setWarning,
    renameExecutionSession: props.renameExecutionSession,
    executionLifecycle: props.executionLifecycle,
    projectLifecycle: props.projectLifecycle,
    deleteExecutionSession: props.deleteExecutionSession,
    deleteProject: props.deleteProject,
    t,
  });

  const resetSide = (): void => {
    resetWorkspaceSide();
    lifecycle.resetLifecycleDialogs();
  };

  const listNav = useProjectListNavigation({
    screen,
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
    listLoader,
    resetSide,
    listProjects,
    getProject,
    createProject,
    activate,
    watchProject,
    release,
    t,
  });

  const nav = useProjectNavigationEffects({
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
    readProjectSnapshot: props.readProjectSnapshot,
    beginNavigation: props.beginNavigation,
    layout,
    reading,
    lifecycle,
    resetSide,
    setExecutionCreateOrigin: execution.setExecutionCreateOrigin,
    setSettingsWindow,
    setBusy,
    setError,
    setWarning,
    t,
  });

  const settingsActions = useMemo(
    () => ({
      updateProject: props.updateProject,
      memoryActions: props.memoryActions,
      executionDefaultsActions: props.executionDefaultsActions,
      sessionInstructionsActions: props.sessionInstructionsActions,
      projectInstructionsActions: props.projectInstructionsActions,
      settingsEnvironment: props.settingsEnvironment,
      usageActions: props.usageActions,
      readBackgroundBotStatus: props.readBackgroundBotStatus,
      retryBackgroundMemoryBot: props.retryBackgroundMemoryBot,
    }),
    [
      props.updateProject,
      props.memoryActions,
      props.executionDefaultsActions,
      props.sessionInstructionsActions,
      props.projectInstructionsActions,
      props.settingsEnvironment,
      props.usageActions,
      props.readBackgroundBotStatus,
      props.retryBackgroundMemoryBot,
    ],
  );

  const operationDialogs = (
    <ProjectOperationDialogs
      projectDetail={projectDetail}
      lifecycle={lifecycle}
      t={t}
    />
  );

  if (
    screen.kind === "loading" ||
    (screen.kind === "list" &&
      listNav.currentListRead.loading &&
      listNav.currentListRead.projects === undefined &&
      !listNav.currentListRead.failed)
  ) {
    return (
      <main className="dsh-projects dsp-theme">
        <div className="dsh-projects__list-page">
          <LoadingState label={t("list.loading")} />
        </div>
      </main>
    );
  }

  if (screen.kind === "list") {
    return (
      <ErrorBoundary
        resetKey={settingsWindow?.page ?? "list"}
        translate={t}
        scope="project-list"
        onReset={() => setSettingsWindow(undefined)}
      >
        <ProjectListScreen
          operationDialogs={operationDialogs}
          settingsWindow={settingsWindow}
          projectDetail={projectDetail}
          listActionProjectId={listNav.listActionProjectId}
          projectWatchInterruption={projectWatchInterruption}
          settingsActions={settingsActions}
          pickWorkspaceDirectory={props.pickWorkspaceDirectory}
          readProjectForSettings={listNav.readProjectForSettings}
          onCloseSettings={() => setSettingsWindow(undefined)}
          onOpenProject={(projectId, executionSessionId) => {
            void listNav.openProject(projectId, executionSessionId);
          }}
          onOpenProjectListAction={(project, action) => {
            void listNav.openProjectListAction(project, action);
          }}
          currentListRead={listNav.currentListRead}
          showArchivedProjects={listNav.showArchivedProjects}
          onArchiveFilter={listNav.setShowArchivedProjects}
          projectNameQuery={listNav.projectNameQuery}
          onNameQuery={listNav.setProjectNameQuery}
          showCreate={listNav.showCreate}
          onOpenCreate={listNav.openCreateDialog}
          onCancelCreate={() => listNav.setShowCreate(false)}
          onCreateProject={(input) => {
            void listNav.createProjectFromForm(input);
          }}
          busy={busy}
          lifecycleBusy={lifecycle.lifecycleBusy}
          renameBusy={lifecycle.renameBusy}
          error={error}
          projectCreationErrorDetails={listNav.projectCreationErrorDetails}
          projectWorkspaceError={listNav.projectWorkspaceError}
          onClearWorkspaceError={() => listNav.setProjectWorkspaceError(undefined)}
          warning={warning}
          lifecycleNotice={lifecycle.lifecycleNotice}
          projectLifecycleResult={lifecycle.projectLifecycleResult}
          onRetryList={() => {
            void listNav.refreshList();
          }}
          t={t}
        />
      </ErrorBoundary>
    );
  }

  if (
    projectDetail === undefined ||
    projectDetail.project.id !== screen.projectId
  ) {
    return (
      <main className="dsh-projects dsp-theme">
        <div className="dsh-projects__list-page">
          {screen.kind === "deletion" ? (
            <div className="dsh-projects__list-column dsh-projects__deletion-page">
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={listNav.returnToList}
              >
                {t("project.back")}
              </Button>
              <LoadingState label={t("deletion.processing")} rows={1} />
            </div>
          ) : (
            <LoadingState label={t("project.loading")} />
          )}
        </div>
      </main>
    );
  }

  if (
    screen.kind === "deletion" ||
    projectDetail.project.sourceLifecycle !== undefined
  ) {
    return (
      <ProjectDeletionScreen
        detail={projectDetail}
        error={error}
        lifecycle={lifecycle}
        onReturnToList={listNav.returnToList}
        onRefreshProject={(projectId) => {
          void listNav.openProject(projectId);
        }}
        t={t}
      />
    );
  }

  return (
    <ProjectWorkspaceShell
      detail={projectDetail}
      references={screen.references}
      projectNavigation={projectNavigation}
      projectWatchInterruption={projectWatchInterruption}
      memoryWatchDisconnected={memoryWatchDisconnected}
      operationDialogs={operationDialogs}
      layout={layout}
      reading={reading}
      lifecycle={lifecycle}
      execution={execution}
      replyCommittedDetail={nav.replyCommittedDetail}
      replyNavigation={replyNavigation}
      viewEpoch={viewEpoch}
      settingsWindow={settingsWindow}
      setSettingsWindow={setSettingsWindow}
      scheduleWindow={scheduleWindow}
      setScheduleWindow={setScheduleWindow}
      scheduleCloseConfirmation={scheduleCloseConfirmation}
      setScheduleCloseConfirmation={setScheduleCloseConfirmation}
      scheduleDirty={scheduleDirty}
      scheduleViewRevision={scheduleViewRevision}
      setScheduleViewRevision={setScheduleViewRevision}
      busy={busy}
      error={error}
      warning={warning}
      settingsActions={settingsActions}
      libraryActions={props.libraryActions}
      openLibraryOriginal={props.openLibraryOriginal}
      overviewActions={props.overviewActions}
      scheduleActions={props.scheduleActions}
      queryHistory={props.queryHistory}
      readHistory={props.readHistory}
      readConversationFile={props.readConversationFile}
      SessionProvider={props.SessionProvider}
      renderSlot={props.renderSlot}
      onToggleGlobalSidebar={props.onToggleGlobalSidebar}
      pickWorkspaceDirectory={props.pickWorkspaceDirectory}
      renderMainModelControl={props.renderMainModelControl}
      renderSourceConversation={props.renderSourceConversation}
      renderConversation={props.renderConversation}
      onReturnToList={listNav.returnToList}
      onOpenProject={(projectId) => {
        void listNav.openProject(projectId);
      }}
      onReadProjectForSettings={listNav.readProjectForSettings}
      onSelectExecution={nav.selectExecution}
      onOpenReplySession={nav.openReplySession}
      t={t}
    />
  );
}
