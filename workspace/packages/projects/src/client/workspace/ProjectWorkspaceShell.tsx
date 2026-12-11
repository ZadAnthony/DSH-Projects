import {
  useRef,
  type ComponentProps,
  type CSSProperties,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type SetStateAction,
} from "react";
import type {
  PropsLocale,
  PropsRenderSlots,
} from "@deepseek-ai/dsh-client-ui-slots";
import type {
  ProjectDetail,
  ProjectSessionRecord,
} from "../../public-types.ts";
import type { NativeEventSource } from "../../shared/source-types.ts";
import type { ReplySessionLinkTarget } from "../../shared/reply-session-links.ts";
import { SchedulePanel } from "../../features/schedule/client.ts";
import type {
  ProjectPanelNavigation,
  ProjectPanelReference,
  ProjectPanelReferences,
  ProjectWatchInterruption,
  ProjectsPanelActions,
} from "../controller.ts";
import {
  ActionMenu,
  Button,
  ErrorState,
  Feedback,
  IconAction,
  IconChevronLeftOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconSettingsOutlineRegular,
  Modal,
  StateDot,
  Tooltip,
} from "../ui/index.ts";
import { ProjectSettings } from "../ProjectSettings.tsx";
import { MemoryNoticeNavigationContext } from "../MemoryNotice.tsx";
import { ProjectReplyLinksProvider } from "../ProjectReplySessionLinks.tsx";
import {
  ProjectLifecycleReport,
  ProjectUpdatesInterrupted,
} from "../list/ProjectListScreen.tsx";
import {
  ExecutionCreationNotice,
  ExecutionSessionsView,
} from "../sessions/ExecutionSessionsView.tsx";
import {
  ConversationSeats,
  ProjectConversationLifetime,
} from "./ConversationSeats.tsx";
import { OverviewSidebar } from "./OverviewSidebar.tsx";
import type { useWorkspaceLayout } from "../hooks/useWorkspaceLayout.ts";
import type { useProjectReadingState } from "../hooks/useProjectReadingState.ts";
import type { useProjectLifecycleDialogs } from "../hooks/useProjectLifecycleDialogs.ts";
import type { useExecutionCreation } from "../hooks/useExecutionCreation.ts";
import type { SettingsWindowState } from "../hooks/useProjectListNavigation.ts";

export interface ScheduleWindowState {
  readonly sessionId?: string;
  readonly scheduleId?: string;
  readonly create?: boolean;
}

type Translate = PropsLocale<"projects">["t"];
type RenderSlot = PropsRenderSlots<
  | "projects.main.conversation"
  | "projects.execution.conversation"
  | "projects.main.model"
>["renderSlot"];

type SettingsActions = Pick<
  ProjectsPanelActions,
  | "updateProject"
  | "memoryActions"
  | "executionDefaultsActions"
  | "sessionInstructionsActions"
  | "projectInstructionsActions"
  | "settingsEnvironment"
  | "usageActions"
>;

export interface ProjectWorkspaceShellProps {
  readonly detail: ProjectDetail;
  readonly references: ProjectPanelReferences;
  readonly projectNavigation: ProjectPanelNavigation | undefined;
  readonly projectWatchInterruption: ProjectWatchInterruption | undefined;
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
  readonly SessionProvider: ComponentProps<
    typeof ConversationSeats
  >["SessionProvider"];
  readonly renderSlot: RenderSlot;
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
  readonly renderConversation?:
    | ((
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
      ) => ReactNode)
    | undefined;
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
  readonly t: Translate;
}

export function ProjectWorkspaceShell({
  detail,
  references,
  projectNavigation,
  projectWatchInterruption,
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
  const overviewMountKey = useRef<{
    readonly projectId: string;
    readonly updatedAt: string;
    readonly key: string;
  }>();

  const selectedExecution =
    references.executionSessionId === undefined
      ? undefined
      : detail.sessions.find(
          (session) => session.id === references.executionSessionId,
        );
  const mainModelError = detail.modelInitializationErrors?.find(
    (item) => item.hostSessionId === references.main.reference.sessionId,
  );
  const executionModelError = detail.modelInitializationErrors?.find(
    (item) => item.hostSessionId === selectedExecution?.hostSessionId,
  );
  const pendingProjectRestore =
    detail.pendingRestores?.some((item) => item.scope === "project") === true;
  const pendingExecutionRestore =
    !pendingProjectRestore &&
    detail.pendingRestores?.some(
      (item) =>
        item.scope === "session" && item.sessionId === selectedExecution?.id,
    ) === true;
  const librarySession =
    detail.sessions.find(
      (session) => session.id === reading.libraryScopeSessionId,
    ) ?? detail.sessions.find((session) => session.role === "main");
  const showExecutionChat =
    selectedExecution !== undefined && references.execution !== undefined;
  const executionListVisible =
    layout.visibleConversation === "execution" &&
    (layout.showExecutionList || !showExecutionChat);
  const executionPanelId = `${layout.conversationTabsId}-${layout.showExecutionList || !showExecutionChat ? "execution-list" : "execution"}-panel`;

  const priorOverviewKey = overviewMountKey.current;
  if (
    priorOverviewKey?.projectId !== detail.project.id ||
    priorOverviewKey.updatedAt !== detail.project.updatedAt
  ) {
    // A reply navigation refreshes identity metadata, not the user's open board.
    // Independent later watch commits still retain the existing refresh behavior.
    overviewMountKey.current = {
      projectId: detail.project.id,
      updatedAt: detail.project.updatedAt,
      key:
        priorOverviewKey?.projectId === detail.project.id &&
        replyCommittedDetail.current === detail
          ? priorOverviewKey.key
          : detail.project.updatedAt,
    };
  }

  const {
    mode: overviewMode,
    minWidth: overviewMinWidth,
    maxWidth: overviewMaxWidth,
    width: overviewWidth,
  } = layout.overviewLayout;
  const splitConversations =
    showExecutionChat &&
    !executionListVisible &&
    layout.workspaceSize.viewportWidth >= 1600 &&
    layout.conversationWidth >= 1184;

  const navigateConversation = (role: "main" | "execution"): void => {
    replyNavigation.current?.abort();
    const showList = role === "execution" && !showExecutionChat;
    layout.setShowExecutionList(showList);
    layout.setVisibleConversation(role);
    layout.executionListFocus.current =
      showList && !layout.conversationTabTraversal.current;
    const id =
      role === "main" ? detail.project.mainSessionId : selectedExecution?.id;
    if (layout.conversationTabTraversal.current || showList) {
      layout.setFeedbackFocus(undefined);
      layout.restoreFocus.current = undefined;
    } else if (id !== undefined) layout.setFeedbackFocus(id);
  };

  const openSessionFromSettings = (sessionId: string): void => {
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
  };

  const { creationDraft, previousCreation, creationIssue, retainedIssue } =
    execution.resolveProjectCreation(detail);
  const creationNotice =
    creationIssue === undefined ? undefined : (
      <ExecutionCreationNotice
        issue={creationIssue}
        t={t}
        previous={previousCreation}
        retainedIssue={retainedIssue}
        busy={busy || lifecycle.lifecycleBusy || lifecycle.renameBusy}
        onCheck={() => {
          void execution.checkExecutionCreation(
            detail.project.id,
            creationIssue,
            viewEpoch.current,
            previousCreation,
          );
        }}
        onStartAnother={
          previousCreation || !creationIssue.partial
            ? undefined
            : () =>
                execution.startAnotherCreation(
                  detail.project.id,
                  creationIssue,
                  layout.overviewOpen,
                )
        }
        onViewList={() => {
          execution.setExecutionCreateOrigin(undefined);
          layout.setVisibleConversation("execution");
          layout.setShowExecutionList(true);
          layout.executionListFocus.current = true;
          layout.setOverviewOpen(false);
        }}
        onOpen={(checked, session) => onSelectExecution(checked, session)}
      />
    );

  const sessionsOverview = (origin: "central" | "overview"): ReactNode => (
    <ExecutionSessionsView
      detail={detail}
      t={t}
      creatingSession={execution.executionCreateOrigin === origin}
      creationTitle={creationDraft?.title ?? ""}
      creationBlocked={creationDraft?.issue?.partial === true}
      creationNotice={creationNotice}
      onCreationTitleChange={(title) =>
        execution.updateCreationTitle(detail.project.id, title)
      }
      busy={
        busy ||
        lifecycle.lifecycleBusy ||
        lifecycle.renameBusy ||
        creationIssue?.checking === true
      }
      allowCreate={
        !detail.project.archived &&
        !references.main.readOnly &&
        !pendingProjectRestore
      }
      onShowCreate={() => {
        if (!detail.project.archived && !references.main.readOnly)
          execution.setExecutionCreateOrigin((current) =>
            current === origin ? undefined : origin,
          );
      }}
      onCreate={(title) => {
        void execution.createExecution(title);
      }}
      onOpenExecution={(session) => onSelectExecution(detail, session, origin)}
      onContinueDeletion={lifecycle.continueExecutionDeletion}
      onOpenHistory={(opener) => {
        layout.sideOpeners.current.history = opener;
        layout.sideFocusRequest.current = { view: "history" };
        layout.setOverviewOpen(true);
        layout.setSideView("history");
      }}
      onOpenInstructions={(session) =>
        setSettingsWindow({ page: "execution", sessionId: session.id })
      }
      onOpenSchedule={(session) =>
        setScheduleWindow({ sessionId: session.id })
      }
      onRename={(session) => {
        lifecycle.setRenameDraft({
          projectId: detail.project.id,
          sessionId: session.id,
          title: session.title,
          expectedRevision: session.revision,
        });
        lifecycle.setRenameNotice("");
      }}
      onLifecycle={(session) => {
        if (
          session.archived ||
          detail.pendingRestores?.some(
            (item) => item.scope === "session" && item.sessionId === session.id,
          )
        )
          void lifecycle.changeLifecycle("restore", session.id);
        else
          lifecycle.setArchiveConfirmation({
            kind: "execution",
            projectId: detail.project.id,
            sessionId: session.id,
            name: session.title,
          });
      }}
      onDelete={(session) =>
        lifecycle.setDeletionConfirmation({
          kind: "execution",
          projectId: detail.project.id,
          sessionId: session.id,
          name: session.title,
          expectedRevision: session.revision,
        })
      }
    />
  );

  return (
    <ProjectConversationLifetime references={references}>
      <MemoryNoticeNavigationContext.Provider
        value={(notice) => {
          if (
            notice.projectId !== detail.project.id ||
            settingsWindow !== undefined
          )
            return;
          setSettingsWindow({ page: "memory", memoryId: notice.memoryIds[0] });
        }}
      >
        <ProjectReplyLinksProvider
          projectId={detail.project.id}
          onOpen={onOpenReplySession}
          t={t}
        >
          <main className="dsh-projects dsp-theme">
            {operationDialogs}
            {error !== undefined && (
              <>
                <Feedback
                  key={error}
                  text={error}
                  tone="error"
                  onDone={() => {}}
                />
                <ErrorState
                  title={error}
                  {...(busy || lifecycle.lifecycleBusy
                    ? {}
                    : {
                        retry: () => {
                          onOpenProject(detail.project.id);
                        },
                      })}
                  retryLabel={t("list.retry")}
                />
              </>
            )}
            {lifecycle.lifecycleNotice !== undefined && (
              <>
                <Feedback
                  key={lifecycle.lifecycleNotice}
                  text={lifecycle.lifecycleNotice}
                  tone="info"
                  onDone={() => {}}
                />
                <p className="dsh-projects__operation-result" role="status">
                  {lifecycle.lifecycleNotice}
                </p>
              </>
            )}
            {lifecycle.projectLifecycleResult !== undefined && (
              <ProjectLifecycleReport
                t={t}
                result={lifecycle.projectLifecycleResult}
              />
            )}
            {warning !== undefined && (
              <>
                <Feedback
                  key={warning}
                  text={t("create.partialWarning", { value: warning })}
                  tone="warning"
                  onDone={() => {}}
                />
                <p className="dsh-projects__operation-result" role="alert">
                  <StateDot state="warning" />
                  {t("create.partialWarning", { value: warning })}
                </p>
              </>
            )}
            {projectWatchInterruption?.projectId === detail.project.id && (
              <ProjectUpdatesInterrupted
                value={projectWatchInterruption}
                t={t}
                onReturnToList={onReturnToList}
              />
            )}
            <header className="dsh-projects__project-head">
              <div className="dsh-projects__project-ident">
                {onToggleGlobalSidebar !== undefined && (
                  <Tooltip label={t("project.navigation.open")}>
                    <IconAction
                      className="dsh-projects__global-navigation"
                      icon={<IconPanelLeftOutlineRegular size={14} />}
                      aria-label={t("project.navigation.open")}
                      onClick={onToggleGlobalSidebar}
                    />
                  </Tooltip>
                )}
                <Tooltip label={t("project.back")}>
                  <IconAction
                    icon={<IconChevronLeftOutlineRegular size={14} />}
                    aria-label={t("project.back")}
                    onClick={onReturnToList}
                  />
                </Tooltip>
                <Tooltip label={detail.project.name}>
                  <h1 className="dsh-projects__project-title">
                    {detail.project.name}
                  </h1>
                </Tooltip>
              </div>
              <nav
                className="dsh-projects__project-actions"
                aria-label={t("project.actions.label")}
              >
                <Tooltip
                  label={
                    layout.overviewOpen
                      ? t("project.overview.close")
                      : t("project.overview.open")
                  }
                >
                  <IconAction
                    ref={layout.overviewTrigger}
                    className="dsh-projects__overview-trigger"
                    aria-expanded={layout.overviewOpen}
                    aria-controls={`${layout.sideTabsId}-sidebar`}
                    icon={
                      <IconPanelLeftOutlineRegular
                        size={16}
                        className="dsh-projects__overview-icon"
                      />
                    }
                    aria-label={
                      layout.overviewOpen
                        ? t("project.overview.close")
                        : t("project.overview.open")
                    }
                    onClick={() => {
                      layout.setOverviewOpen((open) => !open);
                      if (!layout.overviewOpen) layout.setSideView("sessions");
                    }}
                  />
                </Tooltip>
                <Tooltip label={t("project.settings.open")}>
                  <IconAction
                    icon={<IconSettingsOutlineRegular size={16} />}
                    aria-label={t("project.settings.open")}
                    onClick={() => {
                      setSettingsWindow({ page: "general" });
                    }}
                  />
                </Tooltip>
                <Tooltip label={t("project.lifecycle.scope")}>
                  <span>
                    <ActionMenu
                      className="dsh-projects__project-more"
                      label={t("project.more")}
                      items={[
                        { id: "rename", label: t("project.rename") },
                        {
                          id: "lifecycle",
                          label: pendingProjectRestore
                            ? t("p5.panel.continueProjectRestore")
                            : detail.project.archived
                              ? t("p5.panel.restoreProject")
                              : t("p5.panel.archiveProject"),
                          disabled: lifecycle.lifecycleBusy,
                        },
                        {
                          id: "delete",
                          label: t("deletion.project.open"),
                          danger: true,
                          disabled: lifecycle.lifecycleBusy,
                        },
                      ]}
                      onSelect={(id) => {
                        if (id === "rename")
                          setSettingsWindow({ page: "general" });
                        else if (id === "lifecycle") {
                          if (pendingProjectRestore || detail.project.archived)
                            void lifecycle.changeProjectLifecycle("restore");
                          else
                            lifecycle.setArchiveConfirmation({
                              kind: "project",
                              projectId: detail.project.id,
                              name: detail.project.name,
                            });
                        } else if (id === "delete")
                          lifecycle.setDeletionConfirmation({
                            kind: "project",
                            projectId: detail.project.id,
                            name: detail.project.name,
                            expectedRevision: detail.project.revision,
                          });
                      }}
                    />
                  </span>
                </Tooltip>
              </nav>
            </header>
            <div
              ref={layout.setWorkspaceElement}
              className="dsh-projects__workspace"
              style={
                {
                  "--dsh-projects-overview-width": `${overviewWidth}px`,
                } as CSSProperties
              }
              data-layout={splitConversations ? "split" : "single"}
              data-overview={layout.overviewOpen ? overviewMode : "closed"}
            >
              <ConversationSeats
                detail={detail}
                references={references}
                selectedExecution={selectedExecution}
                showExecutionChat={showExecutionChat}
                executionListVisible={executionListVisible}
                splitConversations={splitConversations}
                visibleConversation={layout.visibleConversation}
                setVisibleConversation={layout.setVisibleConversation}
                conversationTabsId={layout.conversationTabsId}
                executionPanelId={executionPanelId}
                conversationTabTraversal={layout.conversationTabTraversal}
                executionListRegion={layout.executionListRegion}
                mainRegion={layout.mainRegion}
                executionRegion={layout.executionRegion}
                conversationCommits={layout.conversationCommits}
                setConversationCommits={layout.setConversationCommits}
                projectNavigation={projectNavigation}
                pendingProjectRestore={pendingProjectRestore}
                pendingExecutionRestore={pendingExecutionRestore}
                mainModelError={mainModelError}
                executionModelError={executionModelError}
                readingHints={reading.readingHints}
                onOpenReadingHint={reading.openReadingHint}
                onHideReadingHint={reading.hideReadingHint}
                busy={busy}
                lifecycleBusy={lifecycle.lifecycleBusy}
                renameBusy={lifecycle.renameBusy}
                SessionProvider={SessionProvider}
                renderSlot={renderSlot}
                renderConversation={renderConversation}
                sessionsOverviewContent={sessionsOverview("central")}
                onNavigateConversation={navigateConversation}
                onSelectExecution={(session) =>
                  onSelectExecution(detail, session)
                }
                onShowAllExecutions={layout.showAllExecutions}
                onRenameExecution={(session) => {
                  lifecycle.setRenameDraft({
                    projectId: detail.project.id,
                    sessionId: session.id,
                    title: session.title,
                    expectedRevision: session.revision,
                  });
                  lifecycle.setRenameNotice("");
                }}
                onScheduleExecution={(session) =>
                  setScheduleWindow({ sessionId: session.id })
                }
                onDeleteExecution={(session) =>
                  lifecycle.setDeletionConfirmation({
                    kind: "execution",
                    projectId: detail.project.id,
                    sessionId: session.id,
                    name: session.title,
                    expectedRevision: session.revision,
                  })
                }
                onLifecycleExecution={(session) => {
                  if (pendingExecutionRestore || session.archived)
                    void lifecycle.changeLifecycle("restore");
                  else
                    lifecycle.setArchiveConfirmation({
                      kind: "execution",
                      projectId: detail.project.id,
                      sessionId: session.id,
                      name: session.title,
                    });
                }}
                onInstructionsExecution={(session) =>
                  setSettingsWindow({ page: "execution", sessionId: session.id })
                }
                t={t}
              />
              {layout.overviewOpen && (
                <OverviewSidebar
                  detail={detail}
                  selectedExecution={selectedExecution}
                  showExecutionChat={showExecutionChat}
                  visibleConversation={layout.visibleConversation}
                  setVisibleConversation={layout.setVisibleConversation}
                  setShowExecutionList={layout.setShowExecutionList}
                  setOverviewOpen={layout.setOverviewOpen}
                  setFeedbackFocus={layout.setFeedbackFocus}
                  sideTabsId={layout.sideTabsId}
                  sideView={layout.sideView}
                  setSideView={layout.setSideView}
                  overviewMode={overviewMode}
                  overviewWidth={overviewWidth}
                  overviewMinWidth={overviewMinWidth}
                  overviewMaxWidth={overviewMaxWidth}
                  overviewReading={layout.overviewReading}
                  onResizeOverview={layout.setOverviewPreferredWidth}
                  onResizeReading={layout.setReadingPreferredWidth}
                  onCloseOverview={layout.closeOverview}
                  overviewClose={layout.overviewClose}
                  sideRegion={layout.sideRegion}
                  sideBack={layout.sideBack}
                  libraryRegion={layout.libraryRegion}
                  libraryOpener={layout.libraryOpener}
                  libraryFocusSource={layout.libraryFocusSource}
                  sideOpeners={layout.sideOpeners}
                  sideFocusRequest={layout.sideFocusRequest}
                  sourceRequest={reading.sourceRequest}
                  sourceAbort={reading.sourceAbort}
                  sourcePanel={reading.sourcePanel}
                  sourceReturnView={reading.sourceReturnView}
                  libraryReturnView={reading.libraryReturnView}
                  setLibraryReturnView={reading.setLibraryReturnView}
                  libraryOrigin={reading.libraryOrigin}
                  libraryPositions={reading.libraryPositions}
                  libraryReading={reading.libraryReading}
                  setLibraryReading={reading.setLibraryReading}
                  librarySession={librarySession}
                  setLibraryScopeSessionId={reading.setLibraryScopeSessionId}
                  sourceReadingReturn={reading.sourceReadingReturn}
                  setSourceReadingReturn={reading.setSourceReadingReturn}
                  historyReadPanel={reading.historyReadPanel}
                  setHistoryReadPanel={reading.setHistoryReadPanel}
                  conversationReading={reading.conversationReading}
                  setConversationReading={reading.setConversationReading}
                  boardSource={reading.boardSource}
                  unavailableDisposition={reading.unavailableDisposition}
                  overviewMountKey={overviewMountKey.current!.key}
                  scheduleViewRevision={scheduleViewRevision}
                  libraryActions={libraryActions}
                  openLibraryOriginal={openLibraryOriginal}
                  overviewActions={overviewActions}
                  scheduleActions={scheduleActions}
                  queryHistory={queryHistory}
                  readHistory={readHistory}
                  readConversationFile={readConversationFile}
                  pickWorkspaceDirectory={pickWorkspaceDirectory}
                  renderSourceConversation={renderSourceConversation}
                  onOpenProject={onOpenProject}
                  onOpenLibraryReading={reading.openLibraryReading}
                  onRestoreLibraryReading={reading.restoreLibraryReading}
                  onReturnReadingToWork={reading.returnReadingToWork}
                  onOpenSources={reading.openSources}
                  onLocateSource={reading.locateSource}
                  onReadHistoryContext={reading.readHistoryContext}
                  onOpenReplySession={onOpenReplySession}
                  onReturnConversationReading={
                    reading.returnConversationReading
                  }
                  onNavigateOverview={reading.navigateOverview}
                  onOpenMemorySettings={() =>
                    setSettingsWindow({ page: "memory" })
                  }
                  onManageSchedule={(sessionId, scheduleId, create) =>
                    setScheduleWindow({ sessionId, scheduleId, create })
                  }
                  sessionsOverviewContent={sessionsOverview("overview")}
                  t={t}
                />
              )}
            </div>
            {settingsWindow !== undefined && (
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
            )}
            {scheduleWindow !== undefined && (
              <Modal
                open
                title={t("p3.history.schedule.title")}
                className="dsh-projects-schedule dsp-theme dsh-schedule-manager-modal"
                contentClassName="dsh-schedule-manager-content"
                closeLabel={t("p3.history.schedule.close")}
                onClose={() => {
                  if (scheduleDirty.current) {
                    setScheduleCloseConfirmation(true);
                    return;
                  }
                  scheduleDirty.current = false;
                  setScheduleWindow(undefined);
                  setScheduleViewRevision((previous) => previous + 1);
                }}
              >
                <SchedulePanel
                  key={`${detail.project.id}:${scheduleWindow.sessionId ?? "all"}`}
                  translate={t}
                  projectId={detail.project.id}
                  initialSessionId={scheduleWindow.sessionId}
                  initialScheduleId={scheduleWindow.scheduleId}
                  initialCreate={scheduleWindow.create}
                  onDirtyChange={(dirty) => {
                    scheduleDirty.current = dirty;
                  }}
                  actions={scheduleActions(detail.project.id)}
                  onOpenSource={(source) => {
                    if (
                      source.kind !== "message" &&
                      source.kind !== "tool" &&
                      source.kind !== "native-event"
                    )
                      return;
                    scheduleDirty.current = false;
                    setScheduleCloseConfirmation(false);
                    setScheduleWindow(undefined);
                    void reading.openSources([source], "schedule");
                  }}
                  onOpenSession={openSessionFromSettings}
                />
              </Modal>
            )}
            {scheduleWindow !== undefined && scheduleCloseConfirmation && (
              <Modal
                open
                title={t("p3.history.schedule.discard")}
                closeLabel={t("create.discard.keep")}
                onClose={() => setScheduleCloseConfirmation(false)}
                footer={
                  <>
                    <Button
                      variant="ghost"
                      size="md"
                      type="button"
                      data-modal-autofocus
                      onClick={() => setScheduleCloseConfirmation(false)}
                    >
                      {t("create.discard.keep")}
                    </Button>
                    <Button
                      variant="primary"
                      size="md"
                      type="button"
                      onClick={() => {
                        scheduleDirty.current = false;
                        setScheduleCloseConfirmation(false);
                        setScheduleWindow(undefined);
                        setScheduleViewRevision((previous) => previous + 1);
                      }}
                    >
                      {t("create.discard.submit")}
                    </Button>
                  </>
                }
              />
            )}
          </main>
        </ProjectReplyLinksProvider>
      </MemoryNoticeNavigationContext.Provider>
    </ProjectConversationLifetime>
  );
}
