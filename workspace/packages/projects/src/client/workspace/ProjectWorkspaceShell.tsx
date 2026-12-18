import {
  useCallback,
  useMemo,
  useRef,
  type CSSProperties,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type SetStateAction,
} from "react";
import type {
  ProjectDetail,
  ProjectSessionRecord,
} from "../../public-types.ts";
import type {
  NativeEventSource,
  NativeProjectSource,
} from "../../shared/source-types.ts";
import type { ReplySessionLinkTarget } from "../../shared/reply-session-links.ts";
import type {
  ProjectPanelNavigation,
  ProjectPanelReference,
  ProjectPanelReferences,
  ProjectWatchInterruption,
  ProjectsPanelActions,
} from "../controller.ts";
import { ErrorBoundary } from "../ui/index.ts";
import { ProjectSettings } from "../ProjectSettings.tsx";
import { MemoryNoticeNavigationContext } from "../MemoryNotice.tsx";
import { ProjectReplyLinksProvider } from "../ProjectReplySessionLinks.tsx";
import { ProjectUpdatesInterrupted } from "../list/ProjectLifecycleReport.tsx";
import {
  ExecutionCreationNotice,
  ExecutionSessionsView,
} from "../sessions/ExecutionSessionsView.tsx";
import {
  ConversationSeats,
  ProjectConversationLifetime,
} from "./ConversationSeats.tsx";
import { OverviewSidebar } from "./OverviewSidebar.tsx";
import { WorkspaceHeader } from "./WorkspaceHeader.tsx";
import {
  ScheduleManagerModal,
  type ScheduleWindowState,
} from "./ScheduleManagerModal.tsx";
import {
  WorkspaceProvider,
  useStableCallback,
  useWorkspaceContextValues,
  type WorkspaceRenderSlot,
  type WorkspaceSessionProvider,
  type WorkspaceTranslate,
} from "./WorkspaceContext.tsx";
import type { RenderConversationFn } from "./ConversationSeatPane.tsx";
import type { useWorkspaceLayout } from "../hooks/useWorkspaceLayout.ts";
import type { useProjectReadingState } from "../hooks/useProjectReadingState.ts";
import type { useProjectLifecycleDialogs } from "../hooks/useProjectLifecycleDialogs.ts";
import type { useExecutionCreation } from "../hooks/useExecutionCreation.ts";
import type { SettingsWindowState } from "../hooks/useProjectListNavigation.ts";

export type { ScheduleWindowState };

type SettingsActions = Pick<
  ProjectsPanelActions,
  | "updateProject"
  | "memoryActions"
  | "executionDefaultsActions"
  | "sessionInstructionsActions"
  | "projectInstructionsActions"
  | "settingsEnvironment"
  | "usageActions"
> &
  Partial<
    Pick<
      ProjectsPanelActions,
      "readBackgroundBotStatus" | "retryBackgroundMemoryBot"
    >
  >;

export interface ProjectWorkspaceShellProps {
  readonly detail: ProjectDetail;
  readonly references: ProjectPanelReferences;
  readonly projectNavigation: ProjectPanelNavigation | undefined;
  readonly projectWatchInterruption: ProjectWatchInterruption | undefined;
  readonly memoryWatchDisconnected?: boolean;
  readonly operationDialogs: ReactNode;
  readonly layout: ReturnType<typeof useWorkspaceLayout>;
  readonly reading: ReturnType<typeof useProjectReadingState>;
  readonly lifecycle: ReturnType<typeof useProjectLifecycleDialogs>;
  readonly execution: ReturnType<typeof useExecutionCreation>;
  readonly replyCommittedDetail: MutableRefObject<ProjectDetail | undefined>;
  readonly replyNavigation: MutableRefObject<AbortController | undefined>;
  readonly viewEpoch: MutableRefObject<number>;
  readonly settingsWindow: SettingsWindowState | undefined;
  readonly setSettingsWindow: Dispatch<
    SetStateAction<SettingsWindowState | undefined>
  >;
  readonly scheduleWindow: ScheduleWindowState | undefined;
  readonly setScheduleWindow: Dispatch<
    SetStateAction<ScheduleWindowState | undefined>
  >;
  readonly scheduleCloseConfirmation: boolean;
  readonly setScheduleCloseConfirmation: Dispatch<SetStateAction<boolean>>;
  readonly scheduleDirty: MutableRefObject<boolean>;
  readonly scheduleViewRevision: number;
  readonly setScheduleViewRevision: Dispatch<SetStateAction<number>>;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly warning: string | undefined;
  readonly settingsActions: SettingsActions;
  readonly libraryActions: ProjectsPanelActions["libraryActions"];
  readonly openLibraryOriginal: ProjectsPanelActions["openLibraryOriginal"];
  readonly overviewActions: ProjectsPanelActions["overviewActions"];
  readonly scheduleActions: ProjectsPanelActions["scheduleActions"];
  readonly queryHistory: ProjectsPanelActions["queryHistory"];
  readonly readHistory: ProjectsPanelActions["readHistory"];
  readonly readConversationFile: ProjectsPanelActions["readConversationFile"];
  readonly SessionProvider: WorkspaceSessionProvider;
  readonly renderSlot: WorkspaceRenderSlot;
  readonly onToggleGlobalSidebar?: (() => void) | undefined;
  readonly pickWorkspaceDirectory?: (() => Promise<string | null>) | undefined;
  readonly renderMainModelControl?:
    | ((reference: ProjectPanelReference) => ReactNode)
    | undefined;
  readonly renderSourceConversation?:
    | ((
        detail: ProjectDetail,
        source: NativeEventSource,
        options: { readonly readOnly: true },
      ) => ReactNode)
    | undefined;
  readonly renderConversation?: RenderConversationFn | undefined;
  readonly onReturnToList: () => void;
  readonly onOpenProject: (projectId: string) => void;
  readonly onReadProjectForSettings: (
    projectId: string,
  ) => Promise<ProjectDetail>;
  readonly onSelectExecution: (
    detail: ProjectDetail,
    session: ProjectSessionRecord,
    origin?: "central" | "overview",
  ) => void;
  readonly onOpenReplySession: (target: ReplySessionLinkTarget) => Promise<void>;
  readonly t: WorkspaceTranslate;
}

export function ProjectWorkspaceShell({
  detail,
  references,
  projectNavigation,
  projectWatchInterruption,
  memoryWatchDisconnected,
  operationDialogs,
  layout,
  reading,
  lifecycle,
  execution,
  replyCommittedDetail,
  replyNavigation,
  viewEpoch,
  settingsWindow,
  setSettingsWindow,
  scheduleWindow,
  setScheduleWindow,
  scheduleCloseConfirmation,
  setScheduleCloseConfirmation,
  scheduleDirty,
  scheduleViewRevision,
  setScheduleViewRevision,
  busy,
  error,
  warning,
  settingsActions,
  libraryActions,
  openLibraryOriginal,
  overviewActions,
  scheduleActions,
  queryHistory,
  readHistory,
  readConversationFile,
  SessionProvider,
  renderSlot,
  onToggleGlobalSidebar,
  pickWorkspaceDirectory,
  renderMainModelControl,
  renderSourceConversation,
  renderConversation,
  onReturnToList,
  onOpenProject,
  onReadProjectForSettings,
  onSelectExecution,
  onOpenReplySession,
  t,
}: ProjectWorkspaceShellProps): ReactNode {
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const setWorkspaceRef = useCallback(
    (element: HTMLDivElement | null) => {
      workspaceRef.current = element;
      layout.setWorkspaceElement(element);
    },
    [layout.setWorkspaceElement],
  );
  const handleLiveResizeOverview = useCallback((width: number) => {
    workspaceRef.current?.style.setProperty(
      "--dsh-projects-overview-width",
      `${width}px`,
    );
  }, []);
  const settingsOpenRef = useRef(settingsWindow !== undefined);
  settingsOpenRef.current = settingsWindow !== undefined;
  const handleMemoryNoticeNavigation = useCallback(
    (notice: {
      readonly projectId: string;
      readonly memoryIds: readonly string[];
    }) => {
      if (notice.projectId !== detail.project.id || settingsOpenRef.current)
        return;
      setSettingsWindow({ page: "memory", memoryId: notice.memoryIds[0] });
    },
    [detail.project.id, setSettingsWindow],
  );

  const workspace = useWorkspaceContextValues({
    detail,
    references,
    projectNavigation,
    projectWatchInterruption,
    layout,
    reading,
    lifecycle,
    replyCommittedDetail,
    replyNavigation,
    setSettingsWindow,
    setScheduleWindow,
    scheduleViewRevision,
    busy,
    error,
    warning,
    libraryActions,
    openLibraryOriginal,
    overviewActions,
    scheduleActions,
    queryHistory,
    readHistory,
    readConversationFile,
    SessionProvider,
    renderSlot,
    onToggleGlobalSidebar,
    pickWorkspaceDirectory,
    renderSourceConversation,
    renderConversation,
    onLiveResizeOverview: handleLiveResizeOverview,
    onReturnToList,
    onOpenProject,
    onSelectExecution,
    onOpenReplySession,
    t,
  });

  const { actions, core, sidebar } = workspace;

  const openSessionFromSettings = useStableCallback((sessionId: string): void => {
    setSettingsWindow(undefined);
    scheduleDirty.current = false;
    setScheduleCloseConfirmation(false);
    setScheduleWindow(undefined);
    const session = detail.sessions.find((item) => item.id === sessionId);
    if (session?.role === "execution") onSelectExecution(detail, session);
    else if (session?.role === "main") {
      layout.setVisibleConversation("main");
      layout.setOverviewOpen(false);
      layout.setFeedbackFocus(session.id);
    }
  });
  const handleSelectExecutionFromCentral = useStableCallback(
    (session: ProjectSessionRecord) => {
      onSelectExecution(detail, session, "central");
    },
  );
  const handleSelectExecutionFromOverview = useStableCallback(
    (session: ProjectSessionRecord) => {
      onSelectExecution(detail, session, "overview");
    },
  );
  const handleOpenScheduleSource = useStableCallback(
    (source: NativeProjectSource) => {
      void reading.openSources([source], "schedule");
    },
  );
  const handleCreationTitleChange = useStableCallback((title: string) => {
    execution.updateCreationTitle(detail.project.id, title);
  });
  const handleCreateExecution = useStableCallback((title: string) => {
    void execution.createExecution(title);
  });
  const handleContinueDeletion = useStableCallback(
    lifecycle.continueExecutionDeletion,
  );
  const handleOpenHistory = useStableCallback((opener?: HTMLElement) => {
    layout.sideOpeners.current.history = opener;
    layout.sideFocusRequest.current = { view: "history" };
    layout.setOverviewOpen(true);
    layout.setSideView("history");
  });
  const handleShowCreateCentral = useStableCallback(() => {
    if (!detail.project.archived && !references.main.readOnly)
      execution.setExecutionCreateOrigin((current) =>
        current === "central" ? undefined : "central",
      );
  });
  const handleShowCreateOverview = useStableCallback(() => {
    if (!detail.project.archived && !references.main.readOnly)
      execution.setExecutionCreateOrigin((current) =>
        current === "overview" ? undefined : "overview",
      );
  });

  const { creationDraft, previousCreation, creationIssue, retainedIssue } =
    execution.resolveProjectCreation(detail);
  const creationBusy = busy || lifecycle.lifecycleBusy || lifecycle.renameBusy;
  const sessionsBusy = creationBusy || creationIssue?.checking === true;
  const allowCreateExecution =
    !detail.project.archived &&
    !references.main.readOnly &&
    !core.pendingProjectRestore;
  const creationTitle = creationDraft?.title ?? "";
  const creationBlocked = creationDraft?.issue?.partial === true;

  const handleCheckCreation = useStableCallback(() => {
    if (creationIssue === undefined) return;
    void execution.checkExecutionCreation(
      detail.project.id,
      creationIssue,
      viewEpoch.current,
      previousCreation,
    );
  });
  const handleStartAnotherCreation = useStableCallback(() => {
    if (creationIssue === undefined) return;
    execution.startAnotherCreation(
      detail.project.id,
      creationIssue,
      layout.overviewOpen,
    );
  });
  const handleViewExecutionList = useStableCallback(() => {
    execution.setExecutionCreateOrigin(undefined);
    layout.setVisibleConversation("execution");
    layout.setShowExecutionList(true);
    layout.executionListFocus.current = true;
    layout.setOverviewOpen(false);
  });
  const handleOpenCheckedExecution = useStableCallback(
    (checked: ProjectDetail, session: ProjectSessionRecord) => {
      onSelectExecution(checked, session);
    },
  );

  const showStartAnother =
    creationIssue !== undefined && !previousCreation && creationIssue.partial;
  const creationNotice = useMemo(
    () =>
      creationIssue === undefined ? undefined : (
        <ExecutionCreationNotice
          issue={creationIssue}
          t={t}
          previous={previousCreation}
          retainedIssue={retainedIssue}
          busy={creationBusy}
          onCheck={handleCheckCreation}
          onStartAnother={
            showStartAnother ? handleStartAnotherCreation : undefined
          }
          onViewList={handleViewExecutionList}
          onOpen={handleOpenCheckedExecution}
        />
      ),
    [
      creationIssue?.message,
      creationIssue?.code,
      creationIssue?.details,
      creationIssue?.partial,
      creationIssue?.sessionId,
      creationIssue?.carrierId,
      creationIssue?.checking,
      creationIssue?.checkedDetail,
      creationIssue?.readError,
      creationIssue?.submittedTitle,
      previousCreation,
      retainedIssue,
      creationBusy,
      showStartAnother,
      t,
      handleCheckCreation,
      handleStartAnotherCreation,
      handleViewExecutionList,
      handleOpenCheckedExecution,
    ],
  );

  const sharedSessionsProps = useMemo(
    () => ({
      detail,
      t,
      creationTitle,
      creationBlocked,
      creationNotice,
      onCreationTitleChange: handleCreationTitleChange,
      busy: sessionsBusy,
      allowCreate: allowCreateExecution,
      onCreate: handleCreateExecution,
      onContinueDeletion: handleContinueDeletion,
      onOpenHistory: handleOpenHistory,
      onOpenInstructions: actions.onInstructionsExecution,
      onOpenSchedule: actions.onScheduleExecution,
      onRename: actions.onRenameExecution,
      onLifecycle: actions.onLifecycleExecution,
      onDelete: actions.onDeleteExecution,
    }),
    [
      detail,
      t,
      creationTitle,
      creationBlocked,
      creationNotice,
      handleCreationTitleChange,
      sessionsBusy,
      allowCreateExecution,
      handleCreateExecution,
      handleContinueDeletion,
      handleOpenHistory,
      actions.onInstructionsExecution,
      actions.onScheduleExecution,
      actions.onRenameExecution,
      actions.onLifecycleExecution,
      actions.onDeleteExecution,
    ],
  );

  const creatingInCentral = execution.executionCreateOrigin === "central";
  const centralSessionsOverview = useMemo(
    () =>
      core.executionListVisible ? (
        <ExecutionSessionsView
          {...sharedSessionsProps}
          creatingSession={creatingInCentral}
          onShowCreate={handleShowCreateCentral}
          onOpenExecution={handleSelectExecutionFromCentral}
        />
      ) : null,
    [
      core.executionListVisible,
      sharedSessionsProps,
      creatingInCentral,
      handleShowCreateCentral,
      handleSelectExecutionFromCentral,
    ],
  );

  const creatingInOverview = execution.executionCreateOrigin === "overview";
  const sidebarSessionsOverview = useMemo(
    () => (
      <ExecutionSessionsView
        {...sharedSessionsProps}
        creatingSession={creatingInOverview}
        onShowCreate={handleShowCreateOverview}
        onOpenExecution={handleSelectExecutionFromOverview}
      />
    ),
    [
      sharedSessionsProps,
      creatingInOverview,
      handleShowCreateOverview,
      handleSelectExecutionFromOverview,
    ],
  );

  return (
    <ProjectConversationLifetime references={references}>
      <MemoryNoticeNavigationContext.Provider
        value={handleMemoryNoticeNavigation}
      >
        <ProjectReplyLinksProvider
          projectId={detail.project.id}
          onOpen={actions.onOpenReplySession}
          t={t}
        >
          <WorkspaceProvider value={workspace}>
            <main className="dsh-projects dsp-theme">
              {operationDialogs}
              <WorkspaceHeader overviewOpen={layout.overviewOpen} />
              <div
                ref={setWorkspaceRef}
                className="dsh-projects__workspace"
                style={
                  {
                    "--dsh-projects-overview-width": `${sidebar.overviewWidth}px`,
                  } as CSSProperties
                }
                data-layout={core.splitConversations ? "split" : "single"}
                data-overview={
                  layout.overviewOpen ? sidebar.overviewMode : "closed"
                }
              >
                <ConversationSeats
                  sessionsOverviewContent={centralSessionsOverview}
                />
                {layout.overviewOpen && (
                  <ErrorBoundary
                    resetKey={`${detail.project.id}:${layout.sideView}`}
                    translate={t}
                    scope="overview-sidebar"
                  >
                    <OverviewSidebar
                      sessionsOverviewContent={sidebarSessionsOverview}
                    />
                  </ErrorBoundary>
                )}
              </div>
              {settingsWindow !== undefined && (
                <ErrorBoundary
                  resetKey={`${detail.project.id}:${settingsWindow.page}`}
                  translate={t}
                  scope="project-settings"
                  onReset={() => {
                    settingsOpenRef.current = false;
                    setSettingsWindow(undefined);
                  }}
                >
                  <ProjectSettings
                    runtimeNotice={
                      projectWatchInterruption?.projectId === detail.project.id ? (
                        <ProjectUpdatesInterrupted
                          value={projectWatchInterruption}
                          t={t}
                        />
                      ) : undefined
                    }
                    detail={detail}
                    translate={t}
                    actions={settingsActions}
                    memoryWatchDisconnected={memoryWatchDisconnected}
                    pickWorkspaceDirectory={pickWorkspaceDirectory}
                    readProject={onReadProjectForSettings}
                    initialPage={settingsWindow.page}
                    initialSessionId={settingsWindow.sessionId}
                    initialMemoryId={settingsWindow.memoryId}
                    initialNameEditing={settingsWindow.nameEditing}
                    mainModelControl={
                      renderMainModelControl === undefined ? (
                        <SessionProvider session={references.main.reference}>
                          {renderSlot("projects.main.model", {})}
                        </SessionProvider>
                      ) : (
                        renderMainModelControl(references.main)
                      )
                    }
                    onClose={() => {
                      setSettingsWindow(undefined);
                    }}
                    onOpenNativeModel={openSessionFromSettings}
                  />
                </ErrorBoundary>
              )}
              <ScheduleManagerModal
                projectId={detail.project.id}
                scheduleWindow={scheduleWindow}
                setScheduleWindow={setScheduleWindow}
                scheduleCloseConfirmation={scheduleCloseConfirmation}
                setScheduleCloseConfirmation={setScheduleCloseConfirmation}
                scheduleDirty={scheduleDirty}
                setScheduleViewRevision={setScheduleViewRevision}
                scheduleActions={scheduleActions}
                onOpenScheduleSource={handleOpenScheduleSource}
                onOpenSession={openSessionFromSettings}
                t={t}
              />
            </main>
          </WorkspaceProvider>
        </ProjectReplyLinksProvider>
      </MemoryNoticeNavigationContext.Provider>
    </ProjectConversationLifetime>
  );
}
