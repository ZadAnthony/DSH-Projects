import { useMemo, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { OverviewPanel } from "../../features/overview/client.ts";
import { ScheduleOverview } from "../../features/schedule/client.ts";
import { Button } from "../ui/index.ts";
import { HistoryConversationReader } from "../history/HistoryConversationReader.tsx";
import { LibraryReader } from "../library/index.ts";
import { ConversationFileReader } from "../ConversationFileReader.tsx";
import { ProjectSourcesPanel } from "../sources/ProjectSourcesPanel.tsx";
import { libraryPositionKey } from "../hooks/useProjectReadingState.ts";
import { BoardSourceView } from "./BoardSourceView.tsx";
import { HistoryAttachmentViewer } from "./HistoryAttachmentViewer.tsx";
import {
  useWorkspaceActions,
  useWorkspaceCore,
  useWorkspaceSidebar,
} from "./WorkspaceContext.tsx";

export interface OverviewSidebarBodyProps {
  readonly sessionsOverviewContent: ReactNode;
}

export function OverviewSidebarBody({
  sessionsOverviewContent,
}: OverviewSidebarBodyProps): ReactNode {
  const { detail } = useWorkspaceCore();
  const {
    sideView,
    sourcePanel,
    sourceReturnView,
    libraryReading,
    historyReadPanel,
    conversationReading,
    boardSource,
    unavailableDisposition,
    overviewMountKey,
    scheduleViewRevision,
  } = useWorkspaceSidebar();
  const {
    setSideView,
    libraryOpener,
    libraryFocusSource,
    sideOpeners,
    sideFocusRequest,
    sourceRequest,
    sourceAbort,
    libraryPositions,
    setLibraryReading,
    setSourceReadingReturn,
    setHistoryReadPanel,
    setConversationReading,
    overviewActions,
    scheduleActions,
    openLibraryOriginal,
    readHistory,
    readConversationFile,
    renderSourceConversation,
    onOpenLibraryReading,
    onReturnReadingToWork,
    onOpenSources,
    onLocateSource,
    onReadHistoryContext,
    onOpenReplySession,
    onReturnConversationReading,
    onNavigateOverview,
    onOpenMemorySettings,
    onManageSchedule,
    t,
  } = useWorkspaceActions();

  // Trigger in-place OverviewPanel refreshes when project metadata advances
  // without changing its React key (which would destroy scroll & disclosures).
  const panelOverviewActions = useMemo(
    () => ({ read: overviewActions.read }),
    [overviewActions, overviewMountKey],
  );
  const scheduleTabActive = sideView === "schedule";
  const sidebarScheduleActions = useMemo(
    () => (scheduleTabActive ? scheduleActions(detail.project.id) : undefined),
    [scheduleTabActive, scheduleActions, detail.project.id],
  );

  switch (sideView) {
    case "sources":
      if (sourcePanel !== undefined) {
        return (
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
        );
      }
      break;

    case "history":
    case "library":
      return null;

    case "historyRead":
      if (historyReadPanel !== undefined) {
        const attachmentSource = historyReadPanel.attachmentSource;
        return (
          <div
            className={`dsh-projects__side-body${attachmentSource === undefined ? "" : " dsh-projects__side-body--history-reader"}`}
          >
            <div hidden={attachmentSource !== undefined}>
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
                  onOpenReplySession({
                    projectId: detail.project.id,
                    sessionId,
                  })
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
            {attachmentSource !== undefined && (
              <HistoryAttachmentViewer
                detail={detail}
                attachmentSource={attachmentSource}
                renderSourceConversation={renderSourceConversation}
                t={t}
                onBackToMessage={() => {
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
              />
            )}
          </div>
        );
      }
      break;

    case "conversationFile":
      if (conversationReading !== undefined) {
        const conversationLabel =
          conversationReading.request.role === "main"
            ? t("project.main.label")
            : conversationReading.request.sessionTitle;
        return (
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
                name: conversationLabel,
              })}
              onFeedback={() => {
                void onReturnConversationReading(conversationReading, true);
              }}
              feedbackLabel={t("p3.history.feedbackConversation", {
                name: conversationLabel,
              })}
            />
          </div>
        );
      }
      break;

    case "libraryFile":
      if (libraryReading !== undefined) {
        const originSessionTitle =
          libraryReading.origin.kind === "session"
            ? detail.sessions.find(
                (session) =>
                  session.id ===
                  (libraryReading.origin.kind === "session"
                    ? libraryReading.origin.sessionId
                    : ""),
              )?.title
            : undefined;
        const returnWorkLabel =
          libraryReading.origin.kind === "board"
            ? t("p3.history.returnBoard")
            : t("p3.history.feedbackConversation", {
                name:
                  originSessionTitle ?? t("p3.history.originalConversation"),
              });
        return (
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
                      aria-label={returnWorkLabel}
                      title={returnWorkLabel}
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
        );
      }
      break;

    case "boardSource":
      if (boardSource !== undefined) {
        return (
          <BoardSourceView
            boardSource={boardSource}
            onOpenMemorySettings={onOpenMemorySettings}
            t={t}
          />
        );
      }
      break;

    case "schedule":
      return sidebarScheduleActions === undefined ? null : (
        <div className="dsh-projects__side-body">
          <ScheduleOverview
            key={detail.project.id}
            refreshRevision={scheduleViewRevision}
            translate={t}
            projectId={detail.project.id}
            actions={sidebarScheduleActions}
            onManage={onManageSchedule}
          />
        </div>
      );

    case "board":
      return (
        <div className="dsh-projects__side-body dsh-projects__side-body--flush">
          <OverviewPanel
            translate={t}
            key={`${detail.project.id}:${unavailableDisposition}`}
            projectId={detail.project.id}
            actions={panelOverviewActions}
            onNavigate={(target) => {
              void onNavigateOverview(target);
            }}
          />
        </div>
      );

    default:
      break;
  }

  return (
    <div className="dsh-projects__side-body">{sessionsOverviewContent}</div>
  );
}
