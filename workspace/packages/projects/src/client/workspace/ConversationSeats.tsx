import { memo, useLayoutEffect, type ReactNode } from "react";
import { ErrorBoundary, ErrorState } from "../ui/index.ts";
import type {
  ProjectPanelNavigation,
  ProjectPanelReferences,
} from "../controller.ts";
import { ExecutionControlsBar } from "./ExecutionControlsBar.tsx";
import {
  ConversationSeatPane,
  type ConversationFocusTarget,
} from "./ConversationSeatPane.tsx";
import { useWorkspaceActions, useWorkspaceCore } from "./WorkspaceContext.tsx";

/** The committed chat screen, rather than its asynchronously refreshed controller, owns these mounts. */
export function ProjectConversationLifetime({
  references,
  children,
}: {
  readonly references: ProjectPanelReferences;
  readonly children: ReactNode;
}): ReactNode {
  useLayoutEffect(() => references.mount(), [references]);
  return children;
}

function resolveFocusTarget(
  projectNavigation: ProjectPanelNavigation | undefined,
  projectId: string,
  kind: "main" | "execution",
  sessionId: string | undefined,
): ConversationFocusTarget | undefined {
  if (
    sessionId === undefined ||
    projectNavigation === undefined ||
    projectNavigation.target.source !== undefined ||
    projectNavigation.detail.project.id !== projectId ||
    projectNavigation.target.kind !== kind ||
    projectNavigation.target.sessionId !== sessionId ||
    projectNavigation.target.focusEventSeq === undefined
  )
    return undefined;
  return {
    id: projectNavigation.id,
    eventSeq: projectNavigation.target.focusEventSeq,
    messageId: projectNavigation.target.focusMessageId,
  };
}

export interface ConversationSeatsProps {
  readonly sessionsOverviewContent: ReactNode;
}

export const ConversationSeats = memo(function ConversationSeats({
  sessionsOverviewContent,
}: ConversationSeatsProps): ReactNode {
  const {
    detail,
    references,
    selectedExecution,
    showExecutionChat,
    executionListVisible,
    splitConversations,
    visibleConversation,
    executionPanelId,
    conversationCommits,
    projectNavigation,
    pendingProjectRestore,
    pendingExecutionRestore,
    mainModelError,
    executionModelError,
    readingHints,
    busy,
    lifecycleBusy,
    renameBusy,
  } = useWorkspaceCore();
  const {
    setVisibleConversation,
    conversationTabsId,
    conversationTabTraversal,
    executionListRegion,
    mainRegion,
    executionRegion,
    setConversationCommits,
    onOpenReadingHint,
    onHideReadingHint,
    SessionProvider,
    renderSlot,
    renderConversation,
    onNavigateConversation,
    onSelectExecution,
    onShowAllExecutions,
    onRenameExecution,
    onScheduleExecution,
    onDeleteExecution,
    onLifecycleExecution,
    onInstructionsExecution,
    t,
  } = useWorkspaceActions();

  const mainFocus = resolveFocusTarget(
    projectNavigation,
    detail.project.id,
    "main",
    detail.project.mainSessionId,
  );
  const executionFocus = resolveFocusTarget(
    projectNavigation,
    detail.project.id,
    "execution",
    selectedExecution?.id,
  );

  return (
    <>
      <ExecutionControlsBar
        detail={detail}
        references={references}
        selectedExecution={selectedExecution}
        showExecutionChat={showExecutionChat}
        executionListVisible={executionListVisible}
        splitConversations={splitConversations}
        visibleConversation={visibleConversation}
        setVisibleConversation={setVisibleConversation}
        conversationTabsId={conversationTabsId}
        executionPanelId={executionPanelId}
        conversationTabTraversal={conversationTabTraversal}
        conversationCommits={conversationCommits}
        pendingProjectRestore={pendingProjectRestore}
        pendingExecutionRestore={pendingExecutionRestore}
        busy={busy}
        lifecycleBusy={lifecycleBusy}
        renameBusy={renameBusy}
        onNavigateConversation={onNavigateConversation}
        onSelectExecution={onSelectExecution}
        onShowAllExecutions={onShowAllExecutions}
        onRenameExecution={onRenameExecution}
        onScheduleExecution={onScheduleExecution}
        onDeleteExecution={onDeleteExecution}
        onLifecycleExecution={onLifecycleExecution}
        onInstructionsExecution={onInstructionsExecution}
        t={t}
      />
      <div className="dsh-projects__conversations">
        <section
          ref={executionListRegion}
          tabIndex={-1}
          hidden={!executionListVisible}
          id={`${conversationTabsId}-execution-list-panel`}
          role="tabpanel"
          aria-labelledby={`${conversationTabsId}-execution`}
          className="dsh-projects__conversation-seat"
          data-role="execution-list"
        >
          {executionListVisible && (
            <div className="dsh-projects__execution-directory">
              <ErrorBoundary
                resetKey={detail.project.id}
                translate={t}
                scope="execution-list"
              >
                {sessionsOverviewContent}
              </ErrorBoundary>
            </div>
          )}
        </section>
        <ConversationSeatPane
          seatRole="main"
          regionRef={mainRegion}
          hidden={!splitConversations && visibleConversation === "execution"}
          panelId={`${conversationTabsId}-main-panel`}
          tabId={`${conversationTabsId}-main`}
          splitConversations={splitConversations}
          ariaLabel={t("project.main.label")}
          headingLabel={t("project.conversation.main")}
          onFocusCapture={() => {
            if (
              conversationCommits.main === references &&
              visibleConversation !== "main"
            )
              setVisibleConversation("main");
          }}
          notices={
            <>
              {(detail.project.archived || pendingProjectRestore) && (
                <details className="dsh-projects__readonly">
                  <summary>
                    <span role="status">
                      {t(
                        pendingProjectRestore
                          ? "p3.history.restoreReadonly"
                          : "p3.history.archiveReadonly",
                      )}
                    </span>
                  </summary>
                  <p>
                    {t(
                      pendingProjectRestore
                        ? "p3.history.projectRestoreDetails"
                        : "p3.history.projectArchiveDetails",
                    )}
                  </p>
                </details>
              )}
              {mainModelError !== undefined && (
                <ErrorState
                  inline
                  title={t("p5.panel.mainModelUnknownReadOnly")}
                  diagnostic={{
                    label: t("p5.panel.errorDetails"),
                    content: mainModelError.message,
                  }}
                />
              )}
            </>
          }
          readingHintSessionId={detail.project.mainSessionId}
          readingHints={readingHints}
          onOpenReadingHint={onOpenReadingHint}
          onHideReadingHint={onHideReadingHint}
          reference={references.main}
          references={references}
          projectName={detail.project.name}
          chatClassName="dsh-projects__project-main"
          chatVisible={splitConversations || visibleConversation === "main"}
          focus={mainFocus}
          errorBoundaryResetKey={`${detail.project.id}:${references.main.reference.sessionId}`}
          errorBoundaryScope="main-conversation"
          slotName="projects.main.conversation"
          onContentCommit={(committed) =>
            setConversationCommits((current) =>
              committed
                ? current.main === references
                  ? current
                  : { ...current, main: references }
                : current.main === references
                  ? { ...current, main: undefined }
                  : current,
            )
          }
          SessionProvider={SessionProvider}
          renderSlot={renderSlot}
          renderConversation={renderConversation}
          t={t}
        />
        {showExecutionChat && selectedExecution !== undefined && (
          <ConversationSeatPane
            seatRole="execution"
            regionRef={executionRegion}
            hidden={
              executionListVisible ||
              (!splitConversations && visibleConversation !== "execution")
            }
            panelId={`${conversationTabsId}-execution-panel`}
            tabId={`${conversationTabsId}-execution`}
            splitConversations={splitConversations}
            ariaLabel={t("sessions.chat.label", {
              name: selectedExecution.title,
            })}
            headingLabel={t("project.conversation.execution")}
            onFocusCapture={() => {
              if (
                conversationCommits.execution === references &&
                visibleConversation !== "execution"
              )
                setVisibleConversation("execution");
            }}
            notices={
              <>
                {pendingProjectRestore && (
                  <p className="dsh-projects__readonly" role="status">
                    {t("p3.history.projectRestoreRequired")}
                  </p>
                )}
                {(selectedExecution.archived || pendingExecutionRestore) && (
                  <details className="dsh-projects__readonly">
                    <summary>
                      <span role="status">
                        {t(
                          pendingExecutionRestore
                            ? "p3.history.restoreReadonly"
                            : "p3.history.archiveReadonly",
                        )}
                      </span>
                    </summary>
                    <p>
                      {t(
                        pendingExecutionRestore
                          ? "p3.history.executionRestoreDetails"
                          : "p3.history.executionArchiveDetails",
                      )}
                      {detail.project.archived
                        ? t("p3.history.projectRestoreFirst")
                        : ""}
                    </p>
                  </details>
                )}
                {executionModelError !== undefined && (
                  <ErrorState
                    inline
                    title={t("p5.panel.executionModelUnknownReadOnly")}
                    diagnostic={{
                      label: t("p5.panel.errorDetails"),
                      content: executionModelError.message,
                    }}
                  />
                )}
              </>
            }
            readingHintSessionId={selectedExecution.id}
            readingHints={readingHints}
            onOpenReadingHint={onOpenReadingHint}
            onHideReadingHint={onHideReadingHint}
            loadingLabel={
              lifecycleBusy ? t("p5.panel.processingExecution") : undefined
            }
            reference={references.execution}
            references={references}
            projectName={detail.project.name}
            chatClassName="dsh-projects__session-chat"
            chatHidden={!showExecutionChat || lifecycleBusy}
            chatAriaLabel={t("sessions.chat.label", {
              name: selectedExecution.title,
            })}
            chatVisible={
              showExecutionChat &&
              !executionListVisible &&
              (splitConversations || visibleConversation === "execution") &&
              !lifecycleBusy
            }
            focus={executionFocus}
            errorBoundaryResetKey={
              references.execution === undefined
                ? `${detail.project.id}:${selectedExecution.id}`
                : `${detail.project.id}:${selectedExecution.id}:${references.execution.reference.sessionId}`
            }
            errorBoundaryScope="execution-conversation"
            slotName="projects.execution.conversation"
            onContentCommit={(committed) =>
              setConversationCommits((current) =>
                committed
                  ? current.execution === references
                    ? current
                    : { ...current, execution: references }
                  : current.execution === references
                    ? { ...current, execution: undefined }
                    : current,
              )
            }
            SessionProvider={SessionProvider}
            renderSlot={renderSlot}
            renderConversation={renderConversation}
            t={t}
          />
        )}
      </div>
    </>
  );
});
