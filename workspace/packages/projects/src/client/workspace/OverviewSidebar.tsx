import { memo, type ReactNode } from "react";
import {
  Button,
  ErrorState,
  IconAction,
  IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular,
  SegmentedTabs,
  Tooltip,
} from "../ui/index.ts";
import { HistoryPanel } from "../history/HistoryPanel.tsx";
import { LibraryPanel } from "../library/index.ts";
import { OverviewResizeHandle } from "../OverviewResizeHandle.tsx";
import type { SideView } from "../hooks/useWorkspaceLayout.ts";
import { OverviewSidebarBody } from "./OverviewSidebarBody.tsx";
import {
  useWorkspaceActions,
  useWorkspaceCore,
  useWorkspaceSidebar,
} from "./WorkspaceContext.tsx";

export interface OverviewSidebarProps {
  readonly sessionsOverviewContent: ReactNode;
}

export const OverviewSidebar = memo(function OverviewSidebar({
  sessionsOverviewContent,
}: OverviewSidebarProps): ReactNode {
  const { detail, selectedExecution, showExecutionChat, visibleConversation } =
    useWorkspaceCore();
  const {
    sideView,
    overviewMode,
    overviewWidth,
    overviewMinWidth,
    overviewMaxWidth,
    overviewReading,
    sourcePanel,
    sourceReturnView,
    libraryReturnView,
    librarySession,
    sourceReadingReturn,
    historyReadPanel,
  } = useWorkspaceSidebar();
  const {
    setVisibleConversation,
    setShowExecutionList,
    setOverviewOpen,
    setFeedbackFocus,
    sideTabsId,
    setSideView,
    onResizeOverview,
    onResizeReading,
    onLiveResizeOverview,
    onCloseOverview,
    overviewClose,
    sideRegion,
    sideBack,
    libraryRegion,
    sideOpeners,
    sideFocusRequest,
    sourceRequest,
    sourceAbort,
    setLibraryReturnView,
    libraryOrigin,
    setLibraryScopeSessionId,
    libraryActions,
    openLibraryOriginal,
    queryHistory,
    pickWorkspaceDirectory,
    onOpenProject,
    onOpenLibraryReading,
    onRestoreLibraryReading,
    onOpenSources,
    onReadHistoryContext,
    t,
  } = useWorkspaceActions();

  const showSources = sideView === "sources" && sourcePanel !== undefined;
  const showLibrary = sideView === "library";
  const showHistory = sideView === "history";
  const showHistoryRead =
    sideView === "historyRead" && historyReadPanel !== undefined;

  const sideBackView: SideView = showSources
    ? sourceReturnView
    : showHistoryRead
      ? "history"
      : sideView === "libraryFile" || sideView === "boardSource"
        ? "board"
        : showLibrary
          ? libraryReturnView
          : "sessions";
  const sideBackLabel =
    sideBackView === "chat" && selectedExecution !== undefined
      ? t("sessions.chat.return", { name: selectedExecution.title })
      : sideBackView === "libraryFile"
        ? t("p3.history.returnConversation", {
            name:
              sourceReadingReturn?.selection.name ??
              t("project.library.title"),
          })
        : sideBackView === "library"
          ? t("project.library.back")
          : sideBackView === "history"
            ? t("project.history.title")
            : sideBackView === "board"
              ? t("project.board.back")
              : sideBackView === "schedule"
                ? t("project.schedule.back")
                : t("sessions.chat.back");
  const sideTab =
    sideView === "libraryFile" || sideView === "conversationFile"
      ? "library"
      : sideView === "boardSource"
        ? "board"
        : sideView === "library" ||
            sideView === "board" ||
            sideView === "schedule"
          ? sideView
          : "sessions";
  const sideBackControl = (
    <Tooltip label={sideBackLabel}>
      <Button
        ref={sideBack}
        variant="ghost"
        size="sm"
        icon={<IconChevronLeftOutlineRegular size={14} />}
        aria-label={sideBackLabel}
        onClick={() => {
          sourceRequest.current++;
          sourceAbort.current?.abort();
          if (sideBackView === "chat" && selectedExecution !== undefined) {
            setVisibleConversation("execution");
            setShowExecutionList(false);
            setOverviewOpen(false);
            setFeedbackFocus(selectedExecution.id);
          } else if (
            sideBackView === "libraryFile" &&
            sourceReadingReturn !== undefined
          )
            onRestoreLibraryReading(sourceReadingReturn);
          else {
            sideFocusRequest.current = {
              view: sideBackView,
              target: sideOpeners.current[sideView],
            };
            setSideView(sideBackView);
          }
        }}
      />
    </Tooltip>
  );

  return (
    <aside
      id={`${sideTabsId}-sidebar`}
      className="dsh-projects__overview-panel"
      data-mode={overviewMode}
      aria-label={t("project.overview.panelTitle")}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.defaultPrevented
        ) {
          event.preventDefault();
          event.stopPropagation();
          onCloseOverview();
        }
      }}
    >
      {overviewMode === "inline" && (
        <OverviewResizeHandle
          width={overviewWidth}
          min={overviewMinWidth}
          max={overviewMaxWidth}
          onResize={overviewReading ? onResizeReading : onResizeOverview}
          onLiveResize={onLiveResizeOverview}
          controls={`${sideTabsId}-sidebar`}
          label={t("project.overview.resize")}
          formatValue={(width) => t("project.overview.width", { width })}
        />
      )}
      <header className="dsh-projects__overview-head">
        <h2>{t("project.overview.panelTitle")}</h2>
        <IconAction
          ref={overviewClose}
          icon={<IconCloseOutlineRegular size={16} />}
          aria-label={t("project.overview.close")}
          onClick={onCloseOverview}
        />
      </header>
      <nav
        className="dsh-projects__side-tabs"
        aria-label={t("p3.history.sidebar")}
      >
        <SegmentedTabs
          className="dsh-projects__side-tab-items"
          label={t("p3.history.sidebar")}
          value={sideTab}
          items={[
            {
              value: "sessions",
              label: t("project.overview.title"),
              id: `${sideTabsId}-sessions`,
              panelId: `${sideTabsId}-sessions-panel`,
            },
            {
              value: "board",
              label: t("p3.history.board.tab"),
              id: `${sideTabsId}-board`,
              panelId: `${sideTabsId}-board-panel`,
            },
            {
              value: "library",
              label: t("project.library.title"),
              id: `${sideTabsId}-library`,
              panelId: `${sideTabsId}-library-panel`,
            },
            {
              value: "schedule",
              label: t("p3.history.schedule.tab"),
              id: `${sideTabsId}-schedule`,
              panelId: `${sideTabsId}-schedule-panel`,
            },
          ]}
          onChange={(view) => {
            if (view === "library" && sideView !== "library") {
              setLibraryReturnView(
                visibleConversation === "execution" && showExecutionChat
                  ? "chat"
                  : "sessions",
              );
              const originSession =
                visibleConversation === "execution" && showExecutionChat
                  ? selectedExecution
                  : detail.sessions.find((session) => session.role === "main");
              libraryOrigin.current =
                originSession === undefined
                  ? { kind: "library" }
                  : { kind: "session", sessionId: originSession.id };
              setLibraryScopeSessionId(originSession?.id);
            }
            setSideView(view);
          }}
        />
      </nav>
      {(["sessions", "board", "library", "schedule"] as const)
        .filter((view) => view !== sideTab)
        .map((view) => (
          <div
            key={view}
            hidden
            role="tabpanel"
            id={`${sideTabsId}-${view}-panel`}
            aria-labelledby={`${sideTabsId}-${view}`}
          />
        ))}
      {/* Leaf content keeps its existing reader/request owner; conversations live in the sibling workspace. */}
      <div
        ref={sideRegion}
        tabIndex={-1}
        className="dsh-projects__side-panel dsh-projects__overview-body"
        role="tabpanel"
        id={`${sideTabsId}-${sideTab}-panel`}
        aria-labelledby={`${sideTabsId}-${sideTab}`}
      >
        {(showSources ||
          (showLibrary && librarySession === undefined) ||
          showHistory ||
          sideView === "boardSource") && (
          <header className="dsh-projects__side-head">
            <h2 className="dsh-projects__side-title">
              {showSources || sideView === "boardSource"
                ? t("project.sources.title")
                : showLibrary
                  ? t("project.library.title")
                  : t("project.history.title")}
            </h2>
            {sideBackControl}
          </header>
        )}
        <div
          ref={libraryRegion}
          tabIndex={-1}
          hidden={!showLibrary}
          className="dsh-projects__side-body dsh-projects__side-body--flush"
        >
          {librarySession === undefined ? (
            <ErrorState
              title={t("project.library.sessionUnavailable")}
              retry={() => {
                onOpenProject(detail.project.id);
              }}
              retryLabel={t("list.retry")}
            />
          ) : (
            <LibraryPanel
              translate={t}
              active={showLibrary}
              pickWorkspaceDirectory={pickWorkspaceDirectory}
              headerLeading={showLibrary ? sideBackControl : undefined}
              projectId={detail.project.id}
              sessionId={librarySession.id}
              actions={libraryActions}
              onRead={(selection, opener) => {
                void onOpenLibraryReading(
                  selection,
                  undefined,
                  undefined,
                  opener,
                );
              }}
              onOpenOriginal={openLibraryOriginal}
              onOpenSource={(source) => {
                void onOpenSources([source]);
              }}
            />
          )}
        </div>
        {(showHistory || showHistoryRead) && (
          <div hidden={!showHistory} className="dsh-projects__side-body">
            <HistoryPanel
              key={detail.project.id}
              projectId={detail.project.id}
              detail={detail}
              queryHistory={queryHistory}
              readHistory={onReadHistoryContext}
              active={showHistory}
              t={t}
            />
          </div>
        )}
        <OverviewSidebarBody
          sessionsOverviewContent={sessionsOverviewContent}
        />
      </div>
    </aside>
  );
});
