import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  type ComponentType,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import type {
  PropsLocale,
  PropsRenderSlots,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import type {
  OverviewNavigation,
  OverviewSourceView,
} from "../../features/overview/contract.ts";
import type {
  ProjectDetail,
  ProjectLifecycleActionResult,
  ProjectNativeSourceRead,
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
import type { HistoryReadPanelState } from "../history/HistoryPanel.tsx";
import type { LibrarySelection } from "../library/index.ts";
import type { ProjectSourcePanelState } from "../sources/ProjectSourcesPanel.tsx";
import type {
  ConversationReading,
  LibraryReading,
  ReadingOrigin,
  ReadingScrollPosition,
} from "../workflow-reading.ts";
import type {
  ConversationCommitsState,
  FeedbackFocusTarget,
  SideView,
  useWorkspaceLayout,
} from "../hooks/useWorkspaceLayout.ts";
import type {
  SessionReadingHint,
  useProjectReadingState,
} from "../hooks/useProjectReadingState.ts";
import type { useProjectLifecycleDialogs } from "../hooks/useProjectLifecycleDialogs.ts";
import type { SettingsWindowState } from "../hooks/useProjectListNavigation.ts";
import type { ScheduleWindowState } from "./ScheduleManagerModal.tsx";
import type { RenderConversationFn } from "./ConversationSeatPane.tsx";

export type WorkspaceTranslate = PropsLocale<"projects">["t"];
export type WorkspaceRenderSlot = PropsRenderSlots<
  | "projects.main.conversation"
  | "projects.execution.conversation"
  | "projects.main.model"
>["renderSlot"];

export type WorkspaceSessionProvider = ComponentType<{
  readonly session: ProjectPanelReference["reference"];
  readonly children: ReactNode;
}>;

/** Keeps a referentially stable callback for memoized subtrees while always invoking the latest closure. */
export function useStableCallback<Args extends readonly unknown[], Return>(
  fn: (...args: Args) => Return,
): (...args: Args) => Return {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: Args) => ref.current(...args), []);
}

export interface WorkspaceActionsValue {
  // Stable IDs & DOM/focus refs
  readonly sideTabsId: string;
  readonly conversationTabsId: string;
  readonly overviewTrigger: RefObject<HTMLButtonElement | null>;
  readonly overviewClose: RefObject<HTMLButtonElement | null>;
  readonly sideRegion: RefObject<HTMLDivElement | null>;
  readonly sideBack: RefObject<HTMLButtonElement | null>;
  readonly libraryRegion: RefObject<HTMLDivElement | null>;
  readonly libraryOpener: MutableRefObject<HTMLElement | undefined>;
  readonly libraryFocusSource: MutableRefObject<
    NativeProjectSource | undefined
  >;
  readonly sideOpeners: MutableRefObject<
    Partial<Record<SideView, HTMLElement>>
  >;
  readonly sideFocusRequest: MutableRefObject<
    { readonly view: SideView; readonly target?: HTMLElement } | undefined
  >;
  readonly mainRegion: RefObject<HTMLElement | null>;
  readonly executionRegion: RefObject<HTMLElement | null>;
  readonly executionListRegion: RefObject<HTMLElement | null>;
  readonly conversationTabTraversal: MutableRefObject<boolean>;
  readonly sourceRequest: MutableRefObject<number>;
  readonly sourceAbort: MutableRefObject<AbortController | undefined>;
  readonly libraryOrigin: MutableRefObject<ReadingOrigin>;
  readonly libraryPositions: MutableRefObject<
    Map<string, ReadingScrollPosition>
  >;

  // Stable state setters
  readonly setVisibleConversation: Dispatch<
    SetStateAction<"main" | "execution">
  >;
  readonly setShowExecutionList: Dispatch<SetStateAction<boolean>>;
  readonly setOverviewOpen: Dispatch<SetStateAction<boolean>>;
  readonly setFeedbackFocus: Dispatch<
    SetStateAction<FeedbackFocusTarget | undefined>
  >;
  readonly setSideView: Dispatch<SetStateAction<SideView>>;
  readonly setConversationCommits: Dispatch<
    SetStateAction<ConversationCommitsState>
  >;
  readonly setLibraryReturnView: Dispatch<SetStateAction<"chat" | "sessions">>;
  readonly setLibraryReading: Dispatch<
    SetStateAction<LibraryReading | undefined>
  >;
  readonly setLibraryScopeSessionId: Dispatch<
    SetStateAction<string | undefined>
  >;
  readonly setSourceReadingReturn: Dispatch<
    SetStateAction<LibraryReading | undefined>
  >;
  readonly setHistoryReadPanel: Dispatch<
    SetStateAction<HistoryReadPanelState | undefined>
  >;
  readonly setConversationReading: Dispatch<
    SetStateAction<ConversationReading | undefined>
  >;

  // Header & lifecycle callbacks
  readonly onToggleGlobalSidebar?: (() => void) | undefined;
  readonly onReturnToList: () => void;
  readonly onOpenProject: (projectId: string) => void;
  readonly onToggleOverview: () => void;
  readonly onOpenSettings: () => void;
  readonly onProjectLifecycle: () => void;
  readonly onDeleteProject: () => void;

  // Conversation & execution callbacks
  readonly onNavigateConversation: (role: "main" | "execution") => void;
  readonly onSelectExecution: (session: ProjectSessionRecord) => void;
  readonly onShowAllExecutions: () => void;
  readonly onRenameExecution: (session: ProjectSessionRecord) => void;
  readonly onScheduleExecution: (session: ProjectSessionRecord) => void;
  readonly onDeleteExecution: (session: ProjectSessionRecord) => void;
  readonly onLifecycleExecution: (session: ProjectSessionRecord) => void;
  readonly onInstructionsExecution: (session: ProjectSessionRecord) => void;
  readonly onOpenReadingHint: (hint: SessionReadingHint) => void;
  readonly onHideReadingHint: (sessionId: string) => void;

  // Sidebar & reading callbacks
  readonly onResizeOverview: (width: number) => void;
  readonly onResizeReading: (width: number) => void;
  readonly onLiveResizeOverview?: ((width: number) => void) | undefined;
  readonly onCloseOverview: () => void;
  readonly onOpenLibraryReading: (
    selection: LibrarySelection,
    origin?: ReadingOrigin,
    ownerSessionId?: string,
    opener?: HTMLElement,
  ) => Promise<void>;
  readonly onRestoreLibraryReading: (reading: LibraryReading) => void;
  readonly onReturnReadingToWork: (reading: LibraryReading) => void;
  readonly onOpenSources: (
    sources: readonly NativeProjectSource[],
    returnView?: SideView,
    opener?: HTMLElement,
  ) => Promise<void>;
  readonly onLocateSource: (
    source: NativeProjectSource,
    read: ProjectNativeSourceRead,
  ) => Promise<void>;
  readonly onReadHistoryContext: (
    projectId: string,
    source: NativeProjectSource,
    opener?: HTMLElement,
    keyword?: string,
  ) => Promise<void>;
  readonly onOpenReplySession: (target: ReplySessionLinkTarget) => Promise<void>;
  readonly onReturnConversationReading: (
    reading: ConversationReading,
    feedback: boolean,
  ) => Promise<void>;
  readonly onNavigateOverview: (target: OverviewNavigation) => Promise<void>;
  readonly onOpenMemorySettings: () => void;
  readonly onManageSchedule: (
    sessionId?: string,
    scheduleId?: string,
    create?: boolean,
  ) => void;

  // Host/controller actions & renderers
  readonly libraryActions: ProjectsPanelActions["libraryActions"];
  readonly openLibraryOriginal: ProjectsPanelActions["openLibraryOriginal"];
  readonly overviewActions: ProjectsPanelActions["overviewActions"];
  readonly scheduleActions: ProjectsPanelActions["scheduleActions"];
  readonly queryHistory: ProjectsPanelActions["queryHistory"];
  readonly readHistory: ProjectsPanelActions["readHistory"];
  readonly readConversationFile: ProjectsPanelActions["readConversationFile"];
  readonly SessionProvider: WorkspaceSessionProvider;
  readonly renderSlot: WorkspaceRenderSlot;
  readonly pickWorkspaceDirectory?: (() => Promise<string | null>) | undefined;
  readonly renderSourceConversation?:
    | ((
        detail: ProjectDetail,
        source: NativeEventSource,
        options: { readonly readOnly: true },
      ) => ReactNode)
    | undefined;
  readonly renderConversation?: RenderConversationFn | undefined;
  readonly t: WorkspaceTranslate;
}

export interface WorkspaceCoreValue {
  readonly detail: ProjectDetail;
  readonly references: ProjectPanelReferences;
  readonly selectedExecution: ProjectSessionRecord | undefined;
  readonly showExecutionChat: boolean;
  readonly executionListVisible: boolean;
  readonly splitConversations: boolean;
  readonly visibleConversation: "main" | "execution";
  readonly executionPanelId: string;
  readonly conversationCommits: ConversationCommitsState;
  readonly projectNavigation: ProjectPanelNavigation | undefined;
  readonly pendingProjectRestore: boolean;
  readonly pendingExecutionRestore: boolean;
  readonly mainModelError:
    | { readonly hostSessionId: string; readonly message: string }
    | undefined;
  readonly executionModelError:
    | { readonly hostSessionId: string; readonly message: string }
    | undefined;
  readonly readingHints: Record<string, SessionReadingHint>;
  readonly busy: boolean;
  readonly lifecycleBusy: boolean;
  readonly renameBusy: boolean;
  readonly error: string | undefined;
  readonly warning: string | undefined;
  readonly lifecycleNotice: string | undefined;
  readonly projectLifecycleResult:
    | Pick<ProjectLifecycleActionResult, "stage" | "sessions">
    | undefined;
  readonly projectWatchInterruption: ProjectWatchInterruption | undefined;
}

export interface WorkspaceSidebarValue {
  readonly sideView: SideView;
  readonly overviewMode: "inline" | "stacked";
  readonly overviewWidth: number;
  readonly overviewMinWidth: number;
  readonly overviewMaxWidth: number;
  readonly overviewReading: boolean;
  readonly overviewMountKey: string;
  readonly scheduleViewRevision: number;
  readonly sourcePanel: ProjectSourcePanelState | undefined;
  readonly sourceReturnView: SideView;
  readonly libraryReturnView: "chat" | "sessions";
  readonly libraryReading: LibraryReading | undefined;
  readonly librarySession: ProjectSessionRecord | undefined;
  readonly sourceReadingReturn: LibraryReading | undefined;
  readonly historyReadPanel: HistoryReadPanelState | undefined;
  readonly conversationReading: ConversationReading | undefined;
  readonly boardSource: OverviewSourceView | undefined;
  readonly unavailableDisposition: string;
}

export interface WorkspaceContextBundle {
  readonly actions: WorkspaceActionsValue;
  readonly core: WorkspaceCoreValue;
  readonly sidebar: WorkspaceSidebarValue;
}

const WorkspaceActionsContext = createContext<WorkspaceActionsValue | null>(
  null,
);
const WorkspaceCoreContext = createContext<WorkspaceCoreValue | null>(null);
const WorkspaceSidebarContext = createContext<WorkspaceSidebarValue | null>(
  null,
);

export function WorkspaceProvider({
  value,
  children,
}: {
  readonly value: WorkspaceContextBundle;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <WorkspaceActionsContext.Provider value={value.actions}>
      <WorkspaceCoreContext.Provider value={value.core}>
        <WorkspaceSidebarContext.Provider value={value.sidebar}>
          {children}
        </WorkspaceSidebarContext.Provider>
      </WorkspaceCoreContext.Provider>
    </WorkspaceActionsContext.Provider>
  );
}

export function useWorkspaceActions(): WorkspaceActionsValue {
  const ctx = useContext(WorkspaceActionsContext);
  if (ctx === null)
    throw new Error("useWorkspaceActions must be used within WorkspaceProvider");
  return ctx;
}

export function useWorkspaceCore(): WorkspaceCoreValue {
  const ctx = useContext(WorkspaceCoreContext);
  if (ctx === null)
    throw new Error("useWorkspaceCore must be used within WorkspaceProvider");
  return ctx;
}

export function useWorkspaceSidebar(): WorkspaceSidebarValue {
  const ctx = useContext(WorkspaceSidebarContext);
  if (ctx === null)
    throw new Error("useWorkspaceSidebar must be used within WorkspaceProvider");
  return ctx;
}

export interface WorkspaceContextParams {
  readonly detail: ProjectDetail;
  readonly references: ProjectPanelReferences;
  readonly projectNavigation: ProjectPanelNavigation | undefined;
  readonly projectWatchInterruption: ProjectWatchInterruption | undefined;
  readonly layout: ReturnType<typeof useWorkspaceLayout>;
  readonly reading: ReturnType<typeof useProjectReadingState>;
  readonly lifecycle: ReturnType<typeof useProjectLifecycleDialogs>;
  readonly replyCommittedDetail: MutableRefObject<ProjectDetail | undefined>;
  readonly replyNavigation: MutableRefObject<AbortController | undefined>;
  readonly setSettingsWindow: Dispatch<
    SetStateAction<SettingsWindowState | undefined>
  >;
  readonly setScheduleWindow: Dispatch<
    SetStateAction<ScheduleWindowState | undefined>
  >;
  readonly scheduleViewRevision: number;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly warning: string | undefined;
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
  readonly renderSourceConversation?:
    | ((
        detail: ProjectDetail,
        source: NativeEventSource,
        options: { readonly readOnly: true },
      ) => ReactNode)
    | undefined;
  readonly renderConversation?: RenderConversationFn | undefined;
  readonly onLiveResizeOverview: (width: number) => void;
  readonly onReturnToList: () => void;
  readonly onOpenProject: (projectId: string) => void;
  readonly onSelectExecution: (
    detail: ProjectDetail,
    session: ProjectSessionRecord,
    origin?: "central" | "overview",
  ) => void;
  readonly onOpenReplySession: (target: ReplySessionLinkTarget) => Promise<void>;
  readonly t: WorkspaceTranslate;
}

/** Assembles memoized actions, core, and sidebar context slices for ProjectWorkspaceShell. */
export function useWorkspaceContextValues({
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
  onLiveResizeOverview,
  onReturnToList,
  onOpenProject,
  onSelectExecution,
  onOpenReplySession,
  t,
}: WorkspaceContextParams): WorkspaceContextBundle {
  const overviewMountKey = useRef<
    | {
        readonly projectId: string;
        readonly updatedAt: string;
        readonly key: string;
      }
    | undefined
  >(undefined);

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
  const currentOverviewKey =
    priorOverviewKey?.projectId === detail.project.id &&
    priorOverviewKey.updatedAt === detail.project.updatedAt
      ? priorOverviewKey
      : {
          projectId: detail.project.id,
          updatedAt: detail.project.updatedAt,
          // A reply navigation refreshes identity metadata, not the user's open board.
          // Independent later watch commits still retain the existing refresh behavior.
          key:
            priorOverviewKey?.projectId === detail.project.id &&
            replyCommittedDetail.current === detail
              ? priorOverviewKey.key
              : detail.project.updatedAt,
        };
  overviewMountKey.current = currentOverviewKey;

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

  // Referentially stable callbacks so React.memo on ConversationSeats and OverviewSidebar hits.
  const handleReturnToList = useStableCallback(onReturnToList);
  const handleOpenProject = useStableCallback(onOpenProject);
  const handleToggleOverview = useStableCallback(() => {
    layout.setOverviewOpen((open) => !open);
    if (!layout.overviewOpen) layout.setSideView("sessions");
  });
  const handleOpenSettings = useCallback(() => {
    setSettingsWindow({ page: "general" });
  }, [setSettingsWindow]);
  const handleProjectLifecycle = useStableCallback(() => {
    if (pendingProjectRestore || detail.project.archived)
      void lifecycle.changeProjectLifecycle("restore");
    else
      lifecycle.setArchiveConfirmation({
        kind: "project",
        projectId: detail.project.id,
        name: detail.project.name,
      });
  });
  const handleDeleteProject = useStableCallback(() => {
    lifecycle.setDeletionConfirmation({
      kind: "project",
      projectId: detail.project.id,
      name: detail.project.name,
      expectedRevision: detail.project.revision,
    });
  });

  const handleNavigateConversation = useStableCallback(
    (role: "main" | "execution"): void => {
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
    },
  );
  const handleSelectExecution = useStableCallback(
    (session: ProjectSessionRecord) => {
      onSelectExecution(detail, session);
    },
  );
  const handleShowAllExecutions = useStableCallback(() => {
    layout.showAllExecutions();
  });
  const handleRenameExecution = useStableCallback(
    (session: ProjectSessionRecord) => {
      lifecycle.setRenameDraft({
        projectId: detail.project.id,
        sessionId: session.id,
        title: session.title,
        expectedRevision: session.revision,
      });
      lifecycle.setRenameNotice("");
    },
  );
  const handleScheduleExecution = useCallback(
    (session: ProjectSessionRecord) => {
      setScheduleWindow({ sessionId: session.id });
    },
    [setScheduleWindow],
  );
  const handleDeleteExecution = useStableCallback(
    (session: ProjectSessionRecord) => {
      lifecycle.setDeletionConfirmation({
        kind: "execution",
        projectId: detail.project.id,
        sessionId: session.id,
        name: session.title,
        expectedRevision: session.revision,
      });
    },
  );
  const handleLifecycleExecution = useStableCallback(
    (session: ProjectSessionRecord) => {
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
    },
  );
  const handleInstructionsExecution = useCallback(
    (session: ProjectSessionRecord) => {
      setSettingsWindow({ page: "execution", sessionId: session.id });
    },
    [setSettingsWindow],
  );
  const handleOpenReadingHint = useStableCallback(reading.openReadingHint);
  const handleHideReadingHint = useStableCallback(reading.hideReadingHint);

  const handleCloseOverview = useStableCallback(layout.closeOverview);
  const handleOpenLibraryReading = useStableCallback(
    reading.openLibraryReading,
  );
  const handleRestoreLibraryReading = useStableCallback(
    reading.restoreLibraryReading,
  );
  const handleReturnReadingToWork = useStableCallback(
    (value: LibraryReading) => {
      reading.returnReadingToWork(value, onSelectExecution);
    },
  );
  const handleOpenSources = useStableCallback(reading.openSources);
  const handleLocateSource = useStableCallback(reading.locateSource);
  const handleReadHistoryContext = useStableCallback(
    reading.readHistoryContext,
  );
  const handleOpenReplySession = useStableCallback(onOpenReplySession);
  const handleReturnConversationReading = useStableCallback(
    reading.returnConversationReading,
  );
  const handleNavigateOverview = useStableCallback(
    (target: OverviewNavigation) =>
      reading.navigateOverview(target, onSelectExecution),
  );
  const handleOpenMemorySettings = useCallback(() => {
    setSettingsWindow({ page: "memory" });
  }, [setSettingsWindow]);
  const handleManageSchedule = useCallback(
    (sessionId?: string, scheduleId?: string, create?: boolean) => {
      setScheduleWindow({ sessionId, scheduleId, create });
    },
    [setScheduleWindow],
  );

  const actions = useMemo<WorkspaceActionsValue>(
    () => ({
      sideTabsId: layout.sideTabsId,
      conversationTabsId: layout.conversationTabsId,
      overviewTrigger: layout.overviewTrigger,
      overviewClose: layout.overviewClose,
      sideRegion: layout.sideRegion,
      sideBack: layout.sideBack,
      libraryRegion: layout.libraryRegion,
      libraryOpener: layout.libraryOpener,
      libraryFocusSource: layout.libraryFocusSource,
      sideOpeners: layout.sideOpeners,
      sideFocusRequest: layout.sideFocusRequest,
      mainRegion: layout.mainRegion,
      executionRegion: layout.executionRegion,
      executionListRegion: layout.executionListRegion,
      conversationTabTraversal: layout.conversationTabTraversal,
      sourceRequest: reading.sourceRequest,
      sourceAbort: reading.sourceAbort,
      libraryOrigin: reading.libraryOrigin,
      libraryPositions: reading.libraryPositions,
      setVisibleConversation: layout.setVisibleConversation,
      setShowExecutionList: layout.setShowExecutionList,
      setOverviewOpen: layout.setOverviewOpen,
      setFeedbackFocus: layout.setFeedbackFocus,
      setSideView: layout.setSideView,
      setConversationCommits: layout.setConversationCommits,
      setLibraryReturnView: reading.setLibraryReturnView,
      setLibraryReading: reading.setLibraryReading,
      setLibraryScopeSessionId: reading.setLibraryScopeSessionId,
      setSourceReadingReturn: reading.setSourceReadingReturn,
      setHistoryReadPanel: reading.setHistoryReadPanel,
      setConversationReading: reading.setConversationReading,
      onToggleGlobalSidebar,
      onReturnToList: handleReturnToList,
      onOpenProject: handleOpenProject,
      onToggleOverview: handleToggleOverview,
      onOpenSettings: handleOpenSettings,
      onProjectLifecycle: handleProjectLifecycle,
      onDeleteProject: handleDeleteProject,
      onNavigateConversation: handleNavigateConversation,
      onSelectExecution: handleSelectExecution,
      onShowAllExecutions: handleShowAllExecutions,
      onRenameExecution: handleRenameExecution,
      onScheduleExecution: handleScheduleExecution,
      onDeleteExecution: handleDeleteExecution,
      onLifecycleExecution: handleLifecycleExecution,
      onInstructionsExecution: handleInstructionsExecution,
      onOpenReadingHint: handleOpenReadingHint,
      onHideReadingHint: handleHideReadingHint,
      onResizeOverview: layout.setOverviewPreferredWidth,
      onResizeReading: layout.setReadingPreferredWidth,
      onLiveResizeOverview,
      onCloseOverview: handleCloseOverview,
      onOpenLibraryReading: handleOpenLibraryReading,
      onRestoreLibraryReading: handleRestoreLibraryReading,
      onReturnReadingToWork: handleReturnReadingToWork,
      onOpenSources: handleOpenSources,
      onLocateSource: handleLocateSource,
      onReadHistoryContext: handleReadHistoryContext,
      onOpenReplySession: handleOpenReplySession,
      onReturnConversationReading: handleReturnConversationReading,
      onNavigateOverview: handleNavigateOverview,
      onOpenMemorySettings: handleOpenMemorySettings,
      onManageSchedule: handleManageSchedule,
      libraryActions,
      openLibraryOriginal,
      overviewActions,
      scheduleActions,
      queryHistory,
      readHistory,
      readConversationFile,
      SessionProvider,
      renderSlot,
      pickWorkspaceDirectory,
      renderSourceConversation,
      renderConversation,
      t,
    }),
    [
      layout.sideTabsId,
      layout.conversationTabsId,
      layout.overviewTrigger,
      layout.overviewClose,
      layout.sideRegion,
      layout.sideBack,
      layout.libraryRegion,
      layout.libraryOpener,
      layout.libraryFocusSource,
      layout.sideOpeners,
      layout.sideFocusRequest,
      layout.mainRegion,
      layout.executionRegion,
      layout.executionListRegion,
      layout.conversationTabTraversal,
      reading.sourceRequest,
      reading.sourceAbort,
      reading.libraryOrigin,
      reading.libraryPositions,
      layout.setVisibleConversation,
      layout.setShowExecutionList,
      layout.setOverviewOpen,
      layout.setFeedbackFocus,
      layout.setSideView,
      layout.setConversationCommits,
      reading.setLibraryReturnView,
      reading.setLibraryReading,
      reading.setLibraryScopeSessionId,
      reading.setSourceReadingReturn,
      reading.setHistoryReadPanel,
      reading.setConversationReading,
      onToggleGlobalSidebar,
      handleReturnToList,
      handleOpenProject,
      handleToggleOverview,
      handleOpenSettings,
      handleProjectLifecycle,
      handleDeleteProject,
      handleNavigateConversation,
      handleSelectExecution,
      handleShowAllExecutions,
      handleRenameExecution,
      handleScheduleExecution,
      handleDeleteExecution,
      handleLifecycleExecution,
      handleInstructionsExecution,
      handleOpenReadingHint,
      handleHideReadingHint,
      layout.setOverviewPreferredWidth,
      layout.setReadingPreferredWidth,
      onLiveResizeOverview,
      handleCloseOverview,
      handleOpenLibraryReading,
      handleRestoreLibraryReading,
      handleReturnReadingToWork,
      handleOpenSources,
      handleLocateSource,
      handleReadHistoryContext,
      handleOpenReplySession,
      handleReturnConversationReading,
      handleNavigateOverview,
      handleOpenMemorySettings,
      handleManageSchedule,
      libraryActions,
      openLibraryOriginal,
      overviewActions,
      scheduleActions,
      queryHistory,
      readHistory,
      readConversationFile,
      SessionProvider,
      renderSlot,
      pickWorkspaceDirectory,
      renderSourceConversation,
      renderConversation,
      t,
    ],
  );

  const core = useMemo<WorkspaceCoreValue>(
    () => ({
      detail,
      references,
      selectedExecution,
      showExecutionChat,
      executionListVisible,
      splitConversations,
      visibleConversation: layout.visibleConversation,
      executionPanelId,
      conversationCommits: layout.conversationCommits,
      projectNavigation,
      pendingProjectRestore,
      pendingExecutionRestore,
      mainModelError,
      executionModelError,
      readingHints: reading.readingHints,
      busy,
      lifecycleBusy: lifecycle.lifecycleBusy,
      renameBusy: lifecycle.renameBusy,
      error,
      warning,
      lifecycleNotice: lifecycle.lifecycleNotice,
      projectLifecycleResult: lifecycle.projectLifecycleResult,
      projectWatchInterruption,
    }),
    [
      detail,
      references,
      selectedExecution,
      showExecutionChat,
      executionListVisible,
      splitConversations,
      layout.visibleConversation,
      executionPanelId,
      layout.conversationCommits,
      projectNavigation,
      pendingProjectRestore,
      pendingExecutionRestore,
      mainModelError,
      executionModelError,
      reading.readingHints,
      busy,
      lifecycle.lifecycleBusy,
      lifecycle.renameBusy,
      error,
      warning,
      lifecycle.lifecycleNotice,
      lifecycle.projectLifecycleResult,
      projectWatchInterruption,
    ],
  );

  const sidebar = useMemo<WorkspaceSidebarValue>(
    () => ({
      sideView: layout.sideView,
      overviewMode,
      overviewWidth,
      overviewMinWidth,
      overviewMaxWidth,
      overviewReading: layout.overviewReading,
      overviewMountKey: currentOverviewKey.key,
      scheduleViewRevision,
      sourcePanel: reading.sourcePanel,
      sourceReturnView: reading.sourceReturnView,
      libraryReturnView: reading.libraryReturnView,
      libraryReading: reading.libraryReading,
      librarySession,
      sourceReadingReturn: reading.sourceReadingReturn,
      historyReadPanel: reading.historyReadPanel,
      conversationReading: reading.conversationReading,
      boardSource: reading.boardSource,
      unavailableDisposition: reading.unavailableDisposition,
    }),
    [
      layout.sideView,
      overviewMode,
      overviewWidth,
      overviewMinWidth,
      overviewMaxWidth,
      layout.overviewReading,
      currentOverviewKey.key,
      scheduleViewRevision,
      reading.sourcePanel,
      reading.sourceReturnView,
      reading.libraryReturnView,
      reading.libraryReading,
      librarySession,
      reading.sourceReadingReturn,
      reading.historyReadPanel,
      reading.conversationReading,
      reading.boardSource,
      reading.unavailableDisposition,
    ],
  );

  return useMemo(
    () => ({ actions, core, sidebar }),
    [actions, core, sidebar],
  );
}
