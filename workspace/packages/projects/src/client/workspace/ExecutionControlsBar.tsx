import type {
  Dispatch,
  MutableRefObject,
  ReactNode,
  SetStateAction,
} from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import { ActionMenu, Button, SegmentedTabs, Tag } from "../ui/index.ts";
import type {
  ProjectDetail,
  ProjectSessionRecord,
} from "../../public-types.ts";
import type { ProjectPanelReferences } from "../controller.ts";
import { ExecutionSessionSelector } from "../sessions/ExecutionSessionSelector.tsx";
import type { ConversationCommitsState } from "../hooks/useWorkspaceLayout.ts";

type Translate = PropsLocale<"projects">["t"];

export interface ExecutionControlsBarProps {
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
  readonly conversationCommits: ConversationCommitsState;
  readonly pendingProjectRestore: boolean;
  readonly pendingExecutionRestore: boolean;
  readonly busy: boolean;
  readonly lifecycleBusy: boolean;
  readonly renameBusy: boolean;
  readonly onNavigateConversation: (role: "main" | "execution") => void;
  readonly onSelectExecution: (session: ProjectSessionRecord) => void;
  readonly onShowAllExecutions: () => void;
  readonly onRenameExecution: (session: ProjectSessionRecord) => void;
  readonly onScheduleExecution: (session: ProjectSessionRecord) => void;
  readonly onDeleteExecution: (session: ProjectSessionRecord) => void;
  readonly onLifecycleExecution: (session: ProjectSessionRecord) => void;
  readonly onInstructionsExecution: (session: ProjectSessionRecord) => void;
  readonly t: Translate;
}

export function ExecutionControlsBar({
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
  conversationCommits,
  pendingProjectRestore,
  pendingExecutionRestore,
  busy,
  lifecycleBusy,
  renameBusy,
  onNavigateConversation,
  onSelectExecution,
  onShowAllExecutions,
  onRenameExecution,
  onScheduleExecution,
  onDeleteExecution,
  onLifecycleExecution,
  onInstructionsExecution,
  t,
}: ExecutionControlsBarProps): ReactNode {
  return (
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
      {showExecutionChat && selectedExecution !== undefined && (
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
      )}
    </div>
  );
}
