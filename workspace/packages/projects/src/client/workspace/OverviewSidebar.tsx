import {
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import {
  Button,
  ErrorState,
  IconAction,
  IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular,
  SegmentedTabs,
  Tooltip,
} from "../ui/index.ts";
import { formatUiDate } from "../ui/date-format.ts";
import type {
  OverviewNavigation,
  OverviewSourceView,
} from "../../features/overview/contract.ts";
import { OverviewPanel } from "../../features/overview/client.ts";
import { ScheduleOverview } from "../../features/schedule/client.ts";
import type {
  ProjectDetail,
  ProjectNativeSourceRead,
  ProjectSessionRecord,
} from "../../public-types.ts";
import type {
  NativeEventSource,
  NativeProjectSource,
} from "../../shared/source-types.ts";
import type { ReplySessionLinkTarget } from "../../shared/reply-session-links.ts";
import { HistoryConversationReader } from "../history/HistoryConversationReader.tsx";
import {
  HistoryPanel,
  type HistoryReadPanelState,
} from "../history/HistoryPanel.tsx";
import {
  LibraryPanel,
  LibraryReader,
  type LibrarySelection,
} from "../library/index.ts";
import { ConversationFileReader } from "../ConversationFileReader.tsx";
import { OverviewResizeHandle } from "../OverviewResizeHandle.tsx";
import {
  ProjectSourcesPanel,
  sourceInvalidation,
  unavailableSourceText,
  type ProjectSourcePanelState,
} from "../sources/ProjectSourcesPanel.tsx";
import type { ProjectsPanelActions } from "../controller.ts";
import type {
  ConversationReading,
  LibraryReading,
  ReadingOrigin,
  ReadingScrollPosition,
} from "../workflow-reading.ts";
import type {
  FeedbackFocusTarget,
  SideView,
} from "../hooks/useWorkspaceLayout.ts";
import { libraryPositionKey } from "../hooks/useProjectReadingState.ts";

type Translate = PropsLocale<"projects">["t"];

export function OverviewSidebar({
  detail,
  selectedExecution,
  showExecutionChat,
  visibleConversation,
  setVisibleConversation,
  setShowExecutionList,
  setOverviewOpen,
  setFeedbackFocus,
  sideTabsId,
  sideView,
  setSideView,
  overviewMode,
  overviewWidth,
  overviewMinWidth,
  overviewMaxWidth,
  overviewReading,
  onResizeOverview,
  onResizeReading,
  onCloseOverview,
  overviewClose,
  sideRegion,
  sideBack,
  libraryRegion,
  libraryOpener,
  libraryFocusSource,
  sideOpeners,
  sideFocusRequest,
  sourceRequest,
  sourceAbort,
  sourcePanel,
  sourceReturnView,
  libraryReturnView,
  setLibraryReturnView,
  libraryOrigin,
  libraryPositions,
  libraryReading,
  setLibraryReading,
  librarySession,
  setLibraryScopeSessionId,
  sourceReadingReturn,
  setSourceReadingReturn,
  historyReadPanel,
  setHistoryReadPanel,
  conversationReading,
  setConversationReading,
  boardSource,
  unavailableDisposition,
  overviewMountKey,
  scheduleViewRevision,
  libraryActions,
  openLibraryOriginal,
  overviewActions,
  scheduleActions,
  queryHistory,
  readHistory,
  readConversationFile,
  pickWorkspaceDirectory,
  renderSourceConversation,
  onOpenProject,
  onOpenLibraryReading,
  onRestoreLibraryReading,
  onReturnReadingToWork,
  onOpenSources,
  onLocateSource,
  onReadHistoryContext,
  onOpenReplySession,
  onReturnConversationReading,
  onNavigateOverview,
  onOpenMemorySettings,
  onManageSchedule,
  sessionsOverviewContent,
  t,
}: {
  readonly detail: ProjectDetail;
  readonly selectedExecution: ProjectSessionRecord | undefined;
  readonly showExecutionChat: boolean;
  readonly visibleConversation: "main" | "execution";
  readonly setVisibleConversation: Dispatch<
    SetStateAction<"main" | "execution">
  >;
  readonly setShowExecutionList: Dispatch<SetStateAction<boolean>>;
  readonly setOverviewOpen: Dispatch<SetStateAction<boolean>>;
  readonly setFeedbackFocus: Dispatch<
    SetStateAction<FeedbackFocusTarget | undefined>
  >;
  readonly sideTabsId: string;
  readonly sideView: SideView;
  readonly setSideView: Dispatch<SetStateAction<SideView>>;
  readonly overviewMode: "inline" | "stacked";
  readonly overviewWidth: number;
  readonly overviewMinWidth: number;
  readonly overviewMaxWidth: number;
  readonly overviewReading: boolean;
  readonly onResizeOverview: (width: number) => void;
  readonly onResizeReading: (width: number) => void;
  readonly onCloseOverview: () => void;
  readonly overviewClose: RefObject<HTMLButtonElement>;
  readonly sideRegion: RefObject<HTMLDivElement>;
  readonly sideBack: RefObject<HTMLButtonElement>;
  readonly libraryRegion: RefObject<HTMLDivElement>;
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
  readonly sourceRequest: MutableRefObject<number>;
  readonly sourceAbort: MutableRefObject<AbortController | undefined>;
  readonly sourcePanel: ProjectSourcePanelState | undefined;
  readonly sourceReturnView: SideView;
  readonly libraryReturnView: "chat" | "sessions";
  readonly setLibraryReturnView: Dispatch<SetStateAction<"chat" | "sessions">>;
  readonly libraryOrigin: MutableRefObject<ReadingOrigin>;
  readonly libraryPositions: MutableRefObject<
    Map<string, ReadingScrollPosition>
  >;
  readonly libraryReading: LibraryReading | undefined;
  readonly setLibraryReading: Dispatch<
    SetStateAction<LibraryReading | undefined>
  >;
  readonly librarySession: ProjectSessionRecord | undefined;
  readonly setLibraryScopeSessionId: Dispatch<
    SetStateAction<string | undefined>
  >;
  readonly sourceReadingReturn: LibraryReading | undefined;
  readonly setSourceReadingReturn: Dispatch<
    SetStateAction<LibraryReading | undefined>
  >;
  readonly historyReadPanel: HistoryReadPanelState | undefined;
  readonly setHistoryReadPanel: Dispatch<
    SetStateAction<HistoryReadPanelState | undefined>
  >;
  readonly conversationReading: ConversationReading | undefined;
  readonly setConversationReading: Dispatch<
    SetStateAction<ConversationReading | undefined>
  >;
  readonly boardSource: OverviewSourceView | undefined;
  readonly unavailableDisposition: string;
  readonly overviewMountKey: string;
  readonly scheduleViewRevision: number;
  readonly libraryActions: ProjectsPanelActions["libraryActions"];
  readonly openLibraryOriginal: ProjectsPanelActions["openLibraryOriginal"];
  readonly overviewActions: ProjectsPanelActions["overviewActions"];
  readonly scheduleActions: ProjectsPanelActions["scheduleActions"];
  readonly queryHistory: ProjectsPanelActions["queryHistory"];
  readonly readHistory: ProjectsPanelActions["readHistory"];
  readonly readConversationFile: ProjectsPanelActions["readConversationFile"];
  readonly pickWorkspaceDirectory?: (() => Promise<string | null>) | undefined;
  readonly renderSourceConversation?:
    | ((
        detail: ProjectDetail,
        source: NativeEventSource,
        options: { readonly readOnly: true },
      ) => ReactNode)
    | undefined;
  readonly onOpenProject: (projectId: string) => void;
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
  readonly sessionsOverviewContent: ReactNode;
  readonly t: Translate;
}): ReactNode {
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
        {showSources ? (
          <div className="dsh-projects__side-body">
            <ProjectSourcesPanel
              state={sourcePanel}
              detail={detail}
              t={t}
              onLocate={(source, read) => {
                void onLocateSource(source, read);
              }}
              onRetry={() => {
                void onOpenSources(sourcePanel.sources, sourceReturnView);
              }}
            />
          </div>
        ) : showHistory ? null : showHistoryRead ? (
          <div
            className={`dsh-projects__side-body${historyReadPanel.attachmentSource === undefined ? "" : " dsh-projects__side-body--history-reader"}`}
          >
            <div hidden={historyReadPanel.attachmentSource !== undefined}>
              <HistoryConversationReader
                source={historyReadPanel.source}
                result={historyReadPanel.result}
                loading={historyReadPanel.loading}
                failed={historyReadPanel.failed}
                detail={detail}
                keyword={historyReadPanel.keyword}
                t={t}
                onBack={() => {
                  sourceRequest.current++;
                  sourceAbort.current?.abort();
                  sideFocusRequest.current = {
                    view: "history",
                    target: sideOpeners.current.historyRead,
                  };
                  setSideView("history");
                }}
                onRetry={() => {
                  void onReadHistoryContext(
                    detail.project.id,
                    historyReadPanel.source,
                    sideOpeners.current.historyRead,
                    historyReadPanel.keyword,
                  );
                }}
                onEnter={(sessionId) =>
                  onOpenReplySession({ projectId: detail.project.id, sessionId })
                }
                readPage={(source, start, signal) =>
                  readHistory(
                    detail.project.id,
                    { source, before: 0, after: 0, chatTextStart: start },
                    signal,
                  )
                }
                onViewAttachments={
                  renderSourceConversation === undefined
                    ? undefined
                    : (source, opener) => {
                        setHistoryReadPanel((current) =>
                          current === undefined
                            ? current
                            : {
                                ...current,
                                attachmentSource: source,
                                attachmentOpener: opener,
                              },
                        );
                      }
                }
              />
            </div>
            {historyReadPanel.attachmentSource !== undefined && (
              <>
                <header className="dsh-projects__history-context-actions dsh-projects__history-reading-meta">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<IconChevronLeftOutlineRegular size={14} />}
                    onClick={() => {
                      const opener = historyReadPanel.attachmentOpener;
                      flushSync(() =>
                        setHistoryReadPanel((current) =>
                          current === undefined
                            ? current
                            : {
                                ...current,
                                attachmentSource: undefined,
                                attachmentOpener: undefined,
                              },
                        ),
                      );
                      opener?.focus({ preventScroll: true });
                    }}
                  >
                    {t("project.history.backToMessage")}
                  </Button>
                </header>
                {sourceInvalidation(
                  detail,
                  historyReadPanel.attachmentSource.hostSessionId,
                ) !== undefined ? (
                  <ErrorState
                    title={unavailableSourceText(
                      sourceInvalidation(
                        detail,
                        historyReadPanel.attachmentSource.hostSessionId,
                      )!.kind,
                      t,
                    )}
                  />
                ) : (
                  <div className="dsh-projects__history-reading-content">
                    {renderSourceConversation?.(
                      detail,
                      historyReadPanel.attachmentSource,
                      { readOnly: true },
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        ) : sideView === "conversationFile" &&
          conversationReading !== undefined ? (
          <div className="dsh-projects__side-body dsh-projects__side-body--reader dsh-projects__side-body--flush">
            <ConversationFileReader
              translate={t}
              request={conversationReading.request}
              readConversationFile={readConversationFile}
              initialScrollTop={conversationReading.scrollTop}
              initialOuterScrollTop={conversationReading.outerScrollTop}
              initialOffset={conversationReading.offset}
              initialPresentation={conversationReading.presentation}
              onReadingPosition={({ offset, ...position }) =>
                setConversationReading((previous) =>
                  previous === undefined
                    ? previous
                    : { ...previous, offset, ...position },
                )
              }
              onBack={() => {
                void onReturnConversationReading(conversationReading, false);
              }}
              backLabel={t("p3.history.returnConversation", {
                name:
                  conversationReading.request.role === "main"
                    ? t("project.main.label")
                    : conversationReading.request.sessionTitle,
              })}
              onFeedback={() => {
                void onReturnConversationReading(conversationReading, true);
              }}
              feedbackLabel={t("p3.history.feedbackConversation", {
                name:
                  conversationReading.request.role === "main"
                    ? t("project.main.label")
                    : conversationReading.request.sessionTitle,
              })}
            />
          </div>
        ) : sideView === "libraryFile" && libraryReading !== undefined ? (
          <div className="dsh-projects__side-body dsh-projects__side-body--reader dsh-projects__side-body--flush">
            <LibraryReader
              translate={t}
              selection={libraryReading.selection}
              value={libraryReading.value}
              initialFocusSource={libraryFocusSource.current}
              loading={libraryReading.loading}
              error={libraryReading.error}
              initialScrollTop={libraryReading.scrollTop}
              initialOuterScrollTop={libraryReading.outerScrollTop}
              initialPresentation={libraryReading.presentation}
              onReadingPosition={(position) =>
                setLibraryReading((previous) => {
                  if (previous === undefined) return previous;
                  libraryPositions.current.set(
                    libraryPositionKey(
                      detail.project.id,
                      previous.sessionId,
                      previous.selection,
                    ),
                    position,
                  );
                  return { ...previous, ...position };
                })
              }
              onReload={() => {
                void onOpenLibraryReading(
                  libraryReading.selection,
                  libraryReading.origin,
                  libraryReading.sessionId,
                );
              }}
              onRead={(selection) => {
                void onOpenLibraryReading(
                  selection,
                  libraryReading.origin,
                  libraryReading.sessionId,
                  libraryOpener.current,
                );
              }}
              onBack={() => {
                sideFocusRequest.current = {
                  view: "library",
                  target: libraryOpener.current,
                };
                setSideView("library");
              }}
              backLabel={t("p3.history.libraryList")}
              onOpenOriginal={openLibraryOriginal}
              onOpenSource={(source, opener) => {
                libraryFocusSource.current = source;
                setSourceReadingReturn(libraryReading);
                void onOpenSources([source], "libraryFile", opener);
              }}
              footer={
                <div className="dsh-projects__reader-footer">
                  {libraryReading.origin.kind !== "library" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      aria-label={
                        libraryReading.origin.kind === "board"
                          ? t("p3.history.returnBoard")
                          : t("p3.history.feedbackConversation", {
                              name:
                                detail.sessions.find(
                                  (session) =>
                                    session.id ===
                                    (libraryReading.origin.kind === "session"
                                      ? libraryReading.origin.sessionId
                                      : ""),
                                )?.title ??
                                t("p3.history.originalConversation"),
                            })
                      }
                      title={
                        libraryReading.origin.kind === "board"
                          ? t("p3.history.returnBoard")
                          : t("p3.history.feedbackConversation", {
                              name:
                                detail.sessions.find(
                                  (session) =>
                                    session.id ===
                                    (libraryReading.origin.kind === "session"
                                      ? libraryReading.origin.sessionId
                                      : ""),
                                )?.title ??
                                t("p3.history.originalConversation"),
                            })
                      }
                      onClick={() => onReturnReadingToWork(libraryReading)}
                    >
                      {libraryReading.origin.kind === "board"
                        ? t("p3.history.returnBoard")
                        : t("p3.library.feedback")}
                    </Button>
                  )}
                  {libraryReading.origin.kind === "session" && (
                    <small>{t("p3.history.draftKept")}</small>
                  )}
                </div>
              }
            />
          </div>
        ) : sideView === "boardSource" && boardSource !== undefined ? (
          <div className="dsh-projects__side-body">
            <h3>{boardSource.label}</h3>
            {boardSource.message !== undefined && (
              <p role="status">{boardSource.message}</p>
            )}
            {boardSource.rows.map((row) => (
              <article key={row.id} className="dsh-projects__record">
                <h4>{row.title}</h4>
                {row.fields.map((field, index) => (
                  <p key={index} className="dsh-projects__overview-value">
                    <strong>
                      {field.label}
                      {t("p5.common.colon")}
                    </strong>
                    {field.value}
                  </p>
                ))}
                {row.ownerUpdatedAt !== undefined && (
                  <p>{formatUiDate(row.ownerUpdatedAt, t)}</p>
                )}
              </article>
            ))}
            {boardSource.reference.kind === "memory" && (
              <Button
                variant="outline"
                size="sm"
                onClick={onOpenMemorySettings}
              >
                {t("project.memory.editSettings")}
              </Button>
            )}
          </div>
        ) : sideView === "schedule" ? (
          <div className="dsh-projects__side-body">
            <ScheduleOverview
              key={detail.project.id}
              refreshRevision={scheduleViewRevision}
              translate={t}
              projectId={detail.project.id}
              actions={scheduleActions(detail.project.id)}
              onManage={onManageSchedule}
            />
          </div>
        ) : sideView === "board" ? (
          <div className="dsh-projects__side-body dsh-projects__side-body--flush">
            <OverviewPanel
              translate={t}
              key={`${overviewMountKey}:${unavailableDisposition}`}
              projectId={detail.project.id}
              actions={overviewActions}
              onNavigate={(target) => {
                void onNavigateOverview(target);
              }}
            />
          </div>
        ) : showLibrary ? null : (
          <div className="dsh-projects__side-body">
            {sessionsOverviewContent}
          </div>
        )}
      </div>
    </aside>
  );
}
