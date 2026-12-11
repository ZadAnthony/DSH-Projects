import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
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
} from "@deepseek-ai/dsh-client-ui-slots";
import {
  ActionMenu,
  Button,
  ErrorState,
  LoadingState,
  SegmentedTabs,
  Tag,
} from "../ui/index.ts";
import type {
  ProjectDetail,
  ProjectSessionRecord,
} from "../../public-types.ts";
import type {
  ProjectPanelNavigation,
  ProjectPanelReference,
  ProjectPanelReferences,
} from "../controller.ts";
import { ExecutionSessionSelector } from "../sessions/ExecutionSessionsView.tsx";
import type { ConversationCommitsState } from "../hooks/useWorkspaceLayout.ts";
import type { SessionReadingHint } from "../hooks/useProjectReadingState.ts";

type Translate = PropsLocale<"projects">["t"];

type RenderConversationFn = (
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

/** A legal native input is shown only after its logical owner accepted the physical binding. */
function ProjectConversationReady({
  ready,
  commitKey,
  onContentCommit,
  children,
  t,
}: {
  readonly ready?: Promise<void> | undefined;
  readonly commitKey: ProjectPanelReferences;
  readonly onContentCommit: (committed: boolean) => void;
  readonly children: ReactNode;
  readonly t: Translate;
}): ReactNode {
  const contentCommit = useRef(onContentCommit);
  contentCommit.current = onContentCommit;
  const [settled, setSettled] = useState<{
    readonly ready: Promise<void>;
    readonly error?: string;
  }>();
  useEffect(() => {
    if (ready === undefined) return;
    let active = true;
    void ready.then(
      () => {
        if (active) setSettled({ ready });
      },
      (error) => {
        if (active)
          setSettled({
            ready,
            error: error instanceof Error ? error.message : String(error),
          });
      },
    );
    return () => {
      active = false;
    };
  }, [ready]);
  const contentReady =
    ready === undefined ||
    (settled?.ready === ready && settled.error === undefined);
  useEffect(() => {
    // A binding promise can settle before this component has rendered its children.
    // Child passive mount effects run first; only then may a parent consume input focus.
    if (!contentReady) return;
    const commit = contentCommit.current;
    commit(true);
    // A later mount can reuse cached references; its old DOM commit must not count.
    return () => {
      commit(false);
    };
  }, [commitKey, ready, contentReady]);
  if (ready !== undefined && settled?.ready !== ready)
    return (
      <LoadingState label={t("p5.panel.connectingConversation")} rows={1} />
    );
  if (
    ready !== undefined &&
    settled?.ready === ready &&
    settled.error !== undefined
  )
    return (
      <ErrorState
        title={t("p5.panel.conversationConnectionUnavailable")}
        description={t("p5.panel.conversationConnectionRecovery")}
        diagnostic={{
          label: t("p5.panel.errorDetails"),
          content: settled.error,
        }}
      />
    );
  return children;
}

function ReadingHintBanner({
  hint,
  t,
  onOpen,
  onHide,
}: {
  readonly hint: SessionReadingHint | undefined;
  readonly t: Translate;
  readonly onOpen: (hint: SessionReadingHint) => void;
  readonly onHide: () => void;
}): ReactNode {
  if (hint === undefined) return null;
  const title =
    "reading" in hint
      ? hint.reading.selection.name
      : hint.conversation.request.path
          .replaceAll("\\", "/")
          .split("/")
          .at(-1) || hint.conversation.request.path;
  return (
    <div className="dsh-projects__reading-context">
      <span>
        {hint.mode === "source"
          ? t("p5.panel.checkingSource")
          : t("p5.panel.aboutReadFile")}
      </span>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        onClick={() => onOpen(hint)}
      >
        {title}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        aria-label={t("p5.panel.hideReadingHint")}
        onClick={onHide}
      >
        {t("p5.common.hide")}
      </Button>
    </div>
  );
}

export function ConversationSeats({
  detail,
  references,
  selectedExecution,
  showExecutionChat,
  executionListVisible,
  splitConversations,
  visibleConversation,
  setVisibleConversation,
  conversationTabsId,
  executionPanelId,
  conversationTabTraversal,
  executionListRegion,
  mainRegion,
  executionRegion,
  conversationCommits,
  setConversationCommits,
  projectNavigation,
  pendingProjectRestore,
  pendingExecutionRestore,
  mainModelError,
  executionModelError,
  readingHints,
  onOpenReadingHint,
  onHideReadingHint,
  busy,
  lifecycleBusy,
  renameBusy,
  SessionProvider,
  renderSlot,
  renderConversation,
  sessionsOverviewContent,
  onNavigateConversation,
  onSelectExecution,
  onShowAllExecutions,
  onRenameExecution,
  onScheduleExecution,
  onDeleteExecution,
  onLifecycleExecution,
  onInstructionsExecution,
  t,
}: {
  readonly detail: ProjectDetail;
  readonly references: ProjectPanelReferences;
  readonly selectedExecution: ProjectSessionRecord | undefined;
  readonly showExecutionChat: boolean;
  readonly executionListVisible: boolean;
  readonly splitConversations: boolean;
  readonly visibleConversation: "main" | "execution";
  readonly setVisibleConversation: Dispatch<
    SetStateAction<"main" | "execution">
  >;
  readonly conversationTabsId: string;
  readonly executionPanelId: string;
  readonly conversationTabTraversal: MutableRefObject<boolean>;
  readonly executionListRegion: RefObject<HTMLElement>;
  readonly mainRegion: RefObject<HTMLElement>;
  readonly executionRegion: RefObject<HTMLElement>;
  readonly conversationCommits: ConversationCommitsState;
  readonly setConversationCommits: Dispatch<
    SetStateAction<ConversationCommitsState>
  >;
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
  readonly onOpenReadingHint: (hint: SessionReadingHint) => void;
  readonly onHideReadingHint: (sessionId: string) => void;
  readonly busy: boolean;
  readonly lifecycleBusy: boolean;
  readonly renameBusy: boolean;
  readonly SessionProvider: ComponentType<{
    readonly session: ProjectPanelReference["reference"];
    readonly children: ReactNode;
  }>;
  readonly renderSlot: PropsRenderSlots<
    | "projects.main.conversation"
    | "projects.execution.conversation"
    | "projects.main.model"
  >["renderSlot"];
  readonly renderConversation?: RenderConversationFn | undefined;
  readonly sessionsOverviewContent: ReactNode;
  readonly onNavigateConversation: (role: "main" | "execution") => void;
  readonly onSelectExecution: (session: ProjectSessionRecord) => void;
  readonly onShowAllExecutions: () => void;
  readonly onRenameExecution: (session: ProjectSessionRecord) => void;
  readonly onScheduleExecution: (session: ProjectSessionRecord) => void;
  readonly onDeleteExecution: (session: ProjectSessionRecord) => void;
  readonly onLifecycleExecution: (session: ProjectSessionRecord) => void;
  readonly onInstructionsExecution: (session: ProjectSessionRecord) => void;
  readonly t: Translate;
}): ReactNode {
  const executionControls =
    showExecutionChat && selectedExecution !== undefined ? (
      <div
        className="dsh-projects__execution-controls"
        hidden={
          !splitConversations &&
          (executionListVisible || visibleConversation !== "execution")
        }
        onFocusCapture={() => {
          if (
            conversationCommits.execution === references &&
            visibleConversation !== "execution"
          )
            setVisibleConversation("execution");
        }}
      >
        <ExecutionSessionSelector
          sessions={detail.sessions}
          selected={selectedExecution}
          t={t}
          busy={busy || lifecycleBusy}
          onSelect={onSelectExecution}
          onShowAll={onShowAllExecutions}
        />
        {selectedExecution.archived && (
          <Tag tone="quiet">{t("list.archived.tag")}</Tag>
        )}
        <div className="dsh-projects__session-options">
          <ActionMenu
            label={t("p5.panel.sessionActions")}
            items={[
              {
                id: "rename",
                label: t("p5.common.rename"),
                disabled: lifecycleBusy || renameBusy,
              },
              { id: "schedule", label: t("p3.history.schedule.title") },
              {
                id: "delete",
                label: t("deletion.execution.open"),
                danger: true,
                disabled: lifecycleBusy,
              },
              {
                id: "lifecycle",
                label: pendingExecutionRestore
                  ? t("p5.panel.continueExecutionRestore")
                  : selectedExecution.archived
                    ? t("p5.panel.restoreExecution")
                    : t("p5.panel.archiveExecution"),
                disabled:
                  lifecycleBusy ||
                  pendingProjectRestore ||
                  (selectedExecution.archived && detail.project.archived),
              },
              {
                id: "instructions",
                label: t("p3.history.sessions.instructions"),
              },
            ]}
            onSelect={(id) => {
              if (id === "rename") onRenameExecution(selectedExecution);
              else if (id === "schedule")
                onScheduleExecution(selectedExecution);
              else if (id === "delete") onDeleteExecution(selectedExecution);
              else if (id === "lifecycle")
                onLifecycleExecution(selectedExecution);
              else if (id === "instructions")
                onInstructionsExecution(selectedExecution);
            }}
          />
        </div>
      </div>
    ) : null;

  const mainFocus =
    projectNavigation?.target.source === undefined &&
    projectNavigation?.detail.project.id === detail.project.id &&
    projectNavigation.target.kind === "main" &&
    projectNavigation.target.sessionId === detail.project.mainSessionId &&
    projectNavigation.target.focusEventSeq !== undefined
      ? {
          id: projectNavigation.id,
          eventSeq: projectNavigation.target.focusEventSeq,
          messageId: projectNavigation.target.focusMessageId,
        }
      : undefined;

  const executionFocus =
    selectedExecution !== undefined &&
    projectNavigation?.target.source === undefined &&
    projectNavigation?.detail.project.id === detail.project.id &&
    projectNavigation.target.kind === "execution" &&
    projectNavigation.target.sessionId === selectedExecution.id &&
    projectNavigation.target.focusEventSeq !== undefined
      ? {
          id: projectNavigation.id,
          eventSeq: projectNavigation.target.focusEventSeq,
          messageId: projectNavigation.target.focusMessageId,
        }
      : undefined;

  return (
    <>
      <div className="dsh-projects__conversation-toolbar">
        <div
          className="dsh-projects__conversation-tabs"
          onKeyDownCapture={(event) => {
            conversationTabTraversal.current = [
              "ArrowLeft",
              "ArrowRight",
              "Home",
              "End",
            ].includes(event.key);
          }}
          onKeyUpCapture={() => {
            conversationTabTraversal.current = false;
          }}
          onClickCapture={() => {
            conversationTabTraversal.current = false;
          }}
        >
          {splitConversations ? (
            <div
              role="group"
              aria-label={t("project.conversations.label")}
              className="dsh-projects__conversation-focus-actions"
            >
              {(["main", "execution"] as const).map((role) => (
                <Button
                  key={role}
                  variant="ghost"
                  size="sm"
                  type="button"
                  aria-pressed={visibleConversation === role}
                  onClick={() => onNavigateConversation(role)}
                >
                  {t(`project.conversation.${role}`)}
                </Button>
              ))}
            </div>
          ) : (
            <SegmentedTabs
              className="dsh-projects__conversation-tab-list"
              label={t("project.conversations.label")}
              value={visibleConversation}
              items={[
                {
                  value: "main",
                  label: t("project.conversation.main"),
                  id: `${conversationTabsId}-main`,
                  panelId: `${conversationTabsId}-main-panel`,
                },
                {
                  value: "execution",
                  label: t("project.conversation.execution"),
                  id: `${conversationTabsId}-execution`,
                  panelId: executionPanelId,
                },
              ]}
              onChange={onNavigateConversation}
            />
          )}
        </div>
        {executionControls}
      </div>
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
          <div className="dsh-projects__execution-directory">
            {sessionsOverviewContent}
          </div>
        </section>
        <section
          ref={mainRegion}
          tabIndex={-1}
          hidden={!splitConversations && visibleConversation === "execution"}
          id={`${conversationTabsId}-main-panel`}
          role={!splitConversations ? "tabpanel" : "region"}
          aria-labelledby={
            !splitConversations ? `${conversationTabsId}-main` : undefined
          }
          onFocusCapture={() => {
            if (
              conversationCommits.main === references &&
              visibleConversation !== "main"
            )
              setVisibleConversation("main");
          }}
          className="dsh-projects__conversation-seat"
          data-role="main"
          aria-label={t("project.main.label")}
        >
          <div
            className="dsh-projects__conversation-heading"
            hidden={!splitConversations}
          >
            <Tag className="dsh-projects__conversation-role" tone="quiet">
              {t("project.conversation.main")}
            </Tag>
          </div>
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
          {detail.project.mainSessionId !== undefined && (
            <ReadingHintBanner
              hint={readingHints[detail.project.mainSessionId]}
              t={t}
              onOpen={onOpenReadingHint}
              onHide={() => onHideReadingHint(detail.project.mainSessionId!)}
            />
          )}
          <div className="dsh-projects__project-main">
            <ProjectConversationReady
              t={t}
              ready={references.inputReady}
              commitKey={references}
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
            >
              {renderConversation === undefined ? (
                <SessionProvider session={references.main.reference}>
                  {renderSlot("projects.main.conversation", {
                    focus: mainFocus,
                  })}
                </SessionProvider>
              ) : (
                renderConversation(references.main, {
                  readOnly: references.main.readOnly,
                  projectName: detail.project.name,
                  visible: splitConversations || visibleConversation === "main",
                  focus: mainFocus,
                })
              )}
            </ProjectConversationReady>
          </div>
        </section>
        {showExecutionChat && selectedExecution !== undefined && (
          <section
            ref={executionRegion}
            tabIndex={-1}
            hidden={
              executionListVisible ||
              (!splitConversations && visibleConversation !== "execution")
            }
            id={`${conversationTabsId}-execution-panel`}
            role={splitConversations ? "region" : "tabpanel"}
            aria-labelledby={
              splitConversations ? undefined : `${conversationTabsId}-execution`
            }
            onFocusCapture={() => {
              if (
                conversationCommits.execution === references &&
                visibleConversation !== "execution"
              )
                setVisibleConversation("execution");
            }}
            className="dsh-projects__conversation-seat"
            data-role="execution"
            aria-label={t("sessions.chat.label", {
              name: selectedExecution.title,
            })}
          >
            <div
              className="dsh-projects__conversation-heading"
              hidden={!splitConversations}
            >
              <Tag className="dsh-projects__conversation-role" tone="quiet">
                {t("project.conversation.execution")}
              </Tag>
            </div>
            {pendingProjectRestore && (
              <p className="dsh-projects__readonly" role="status">
                {t("p3.history.projectRestoreRequired")}
              </p>
            )}
            {showExecutionChat &&
              (selectedExecution.archived || pendingExecutionRestore) && (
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
            {showExecutionChat && executionModelError !== undefined && (
              <ErrorState
                inline
                title={t("p5.panel.executionModelUnknownReadOnly")}
                diagnostic={{
                  label: t("p5.panel.errorDetails"),
                  content: executionModelError.message,
                }}
              />
            )}
            {showExecutionChat && (
              <ReadingHintBanner
                hint={readingHints[selectedExecution.id]}
                t={t}
                onOpen={onOpenReadingHint}
                onHide={() => onHideReadingHint(selectedExecution.id)}
              />
            )}
            {showExecutionChat && lifecycleBusy && (
              <LoadingState
                label={t("p5.panel.processingExecution")}
                rows={1}
              />
            )}
            {references.execution !== undefined && (
              <div
                hidden={!showExecutionChat || lifecycleBusy}
                className="dsh-projects__session-chat"
                aria-label={t("sessions.chat.label", {
                  name: selectedExecution.title,
                })}
              >
                <ProjectConversationReady
                  t={t}
                  ready={references.inputReady}
                  commitKey={references}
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
                >
                  {renderConversation === undefined ? (
                    <SessionProvider session={references.execution.reference}>
                      {renderSlot("projects.execution.conversation", {
                        focus: executionFocus,
                      })}
                    </SessionProvider>
                  ) : (
                    renderConversation(references.execution, {
                      readOnly: references.execution.readOnly,
                      projectName: detail.project.name,
                      visible:
                        showExecutionChat &&
                        !executionListVisible &&
                        (splitConversations ||
                          visibleConversation === "execution") &&
                        !lifecycleBusy,
                      focus: executionFocus,
                    })
                  )}
                </ProjectConversationReady>
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}
