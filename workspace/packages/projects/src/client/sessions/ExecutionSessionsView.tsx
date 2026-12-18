import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import {
  ActionMenu,
  Button,
  EmptyState,
  IconChevronLeftOutlineRegular,
  IconPlusOutlineRegular,
  IconProjectAddOutlineRegular,
  Input,
  isElementFocusable,
  ListRow,
  StateDot,
  StatusSegmentedTabs,
  Tooltip,
} from "../ui/index.ts";
import { formatUiDate } from "../ui/date-format.ts";
import { SessionDeletionResults } from "../SessionDeletionResults.tsx";
import type {
  ProjectDetail,
  ProjectSessionDeletionResult,
  ProjectSessionRecord,
} from "../../public-types.ts";
import {
  ExecutionCreationNotice,
  checkedExecutionCreation,
  creationError,
  type ExecutionCreationIssue,
} from "./ExecutionCreationNotice.tsx";
import { ExecutionSessionSelector } from "./ExecutionSessionSelector.tsx";

export {
  ExecutionCreationNotice,
  ExecutionSessionSelector,
  checkedExecutionCreation,
  creationError,
  type ExecutionCreationIssue,
};

type Translate = PropsLocale<"projects">["t"];

export function CreateExecutionSessionForm({
  t,
  busy,
  title,
  blocked,
  notice,
  onChange,
  onSubmit,
  onCancel,
}: {
  readonly t: Translate;
  readonly busy: boolean;
  readonly title: string;
  readonly blocked: boolean;
  readonly notice?: ReactNode;
  readonly onChange: (title: string) => void;
  readonly onSubmit: (title: string) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const nameInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const input = nameInput.current;
    if (isElementFocusable(input)) input.focus({ preventScroll: true });
  }, []);
  return (
    <form
      className="dsh-projects__form dsp-form-section"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || blocked) return;
        onSubmit(title);
      }}
    >
      <label className="dsh-projects__field dsp-field">
        <span>{t("sessions.new.label")}</span>
        <Input
          ref={nameInput}
          value={title}
          placeholder={t("sessions.new.placeholder")}
          disabled={busy}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      {notice}
      <div className="dsh-projects__form-actions">
        <Button
          variant="ghost"
          size="sm"
          type="button"
          disabled={busy}
          onClick={onCancel}
        >
          {t("sessions.new.cancel")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          type="submit"
          disabled={busy || blocked}
        >
          {busy && <StateDot state="ongoing" />}
          {t("sessions.new.submit")}
        </Button>
      </div>
    </form>
  );
}

export function ExecutionSessionsView({
  detail,
  t,
  creatingSession,
  busy,
  allowCreate,
  creationTitle,
  creationBlocked,
  creationNotice,
  onCreationTitleChange,
  onShowCreate,
  onCreate,
  onOpenExecution,
  onContinueDeletion,
  onOpenHistory,
  onOpenInstructions,
  onOpenSchedule,
  onRename,
  onLifecycle,
  onDelete,
}: {
  readonly detail: ProjectDetail;
  readonly t: Translate;
  readonly creatingSession: boolean;
  readonly busy: boolean;
  readonly allowCreate: boolean;
  readonly creationTitle: string;
  readonly creationBlocked: boolean;
  readonly creationNotice?: ReactNode;
  readonly onCreationTitleChange: (title: string) => void;
  readonly onShowCreate: () => void;
  readonly onCreate: (title: string) => void;
  readonly onOpenExecution: (session: ProjectSessionRecord) => void;
  readonly onContinueDeletion: (result: ProjectSessionDeletionResult) => void;
  readonly onOpenHistory: (opener?: HTMLElement) => void;
  readonly onOpenInstructions: (session: ProjectSessionRecord) => void;
  readonly onOpenSchedule: (session: ProjectSessionRecord) => void;
  readonly onRename: (session: ProjectSessionRecord) => void;
  readonly onLifecycle: (session: ProjectSessionRecord) => void;
  readonly onDelete: (session: ProjectSessionRecord) => void;
}): ReactNode {
  const [archivedList, setArchivedList] = useState(false);
  const createTriggers = useRef<(HTMLButtonElement | null)[]>([]);
  const createOpener = useRef(0);
  const cancelFocus = useRef(false);
  useLayoutEffect(() => {
    if (creatingSession || !cancelFocus.current) return;
    cancelFocus.current = false;
    const trigger =
      createTriggers.current[createOpener.current] ?? createTriggers.current[0];
    if (isElementFocusable(trigger)) trigger.focus({ preventScroll: true });
  }, [creatingSession]);
  const executions = detail.sessions.filter(
    (session) =>
      session.role === "execution" && session.archived === archivedList,
  );
  if (allowCreate && creatingSession)
    return (
      <section className="dsh-projects__overview-block dsh-projects__sessions-overview">
        <h2>{t(creationBlocked ? "sessions.new.details" : "sessions.new")}</h2>
        <CreateExecutionSessionForm
          key={creationBlocked ? "result" : "draft"}
          t={t}
          busy={busy}
          title={creationTitle}
          blocked={creationBlocked}
          notice={creationNotice}
          onChange={onCreationTitleChange}
          onSubmit={onCreate}
          onCancel={() => {
            cancelFocus.current = true;
            onShowCreate();
          }}
        />
      </section>
    );
  return (
    <section className="dsh-projects__overview-block dsh-projects__sessions-overview">
      {creationNotice}
      <div className="dsh-projects__session-head">
        <h2>{t("sessions.title")}</h2>
        <div className="dsh-projects__session-actions">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={(event) => onOpenHistory(event.currentTarget)}
          >
            {t("project.history.search")}
          </Button>
          {allowCreate && !creatingSession && (
            <Button
              ref={(element) => {
                createTriggers.current[0] = element;
              }}
              variant="primary"
              size="md"
              icon={<IconPlusOutlineRegular size={14} />}
              onClick={() => {
                createOpener.current = 0;
                onShowCreate();
              }}
            >
              {t(creationBlocked ? "sessions.new.details" : "sessions.new")}
            </Button>
          )}
        </div>
      </div>
      <StatusSegmentedTabs
        label={t("sessions.title")}
        value={archivedList ? "archived" : "active"}
        activeLabel={t("list.filter.active")}
        archivedLabel={t("list.filter.archived")}
        onChange={(value) => setArchivedList(value === "archived")}
      >
        {executions.length === 0 ? (
          <EmptyState
            icon={<IconProjectAddOutlineRegular size={32} />}
            title={t("sessions.empty")}
            description={t("p3.history.sessions.emptyHint")}
            actions={
              allowCreate && !creatingSession ? (
                <Button
                  ref={(element) => {
                    createTriggers.current[1] = element;
                  }}
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    createOpener.current = 1;
                    onShowCreate();
                  }}
                >
                  {t(creationBlocked ? "sessions.new.details" : "sessions.new")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="dsh-projects__session-list">
            {executions.map((session) => (
              <div
                key={session.id}
                className="dsh-projects__session-row-shell"
              >
                <ListRow
                  className="dsh-projects__session-row"
                  aria-label={t("sessions.open", { name: session.title })}
                  onClick={() => onOpenExecution(session)}
                  trailing={
                    <IconChevronLeftOutlineRegular
                      className="dsh-projects__entry-arrow"
                      size={14}
                      aria-hidden="true"
                    />
                  }
                >
                  <Tooltip label={session.title}>
                    <span className="dsh-projects__session-name projects-ui__list-title">
                      {session.title}
                    </span>
                  </Tooltip>
                  <span className="dsh-projects__session-subtitle projects-ui__list-description">
                    {t("project.conversation.execution")} ·{" "}
                    {t(
                      session.archived
                        ? "list.filter.archived"
                        : "list.filter.active",
                    )}
                    {" · "}
                    <time dateTime={session.updatedAt}>
                      {formatUiDate(session.updatedAt, t, { dateOnly: true })}
                    </time>
                  </span>
                </ListRow>
                <ActionMenu
                  label={t("p3.history.sessions.menu", { name: session.title })}
                  items={[
                    {
                      id: "open",
                      label: t("p3.history.sessions.open"),
                      disabled: busy,
                    },
                    {
                      id: "rename",
                      label: t("p5.common.rename"),
                      disabled: busy,
                    },
                    {
                      id: "instructions",
                      label: t("p3.history.sessions.instructions"),
                      disabled: busy,
                    },
                    {
                      id: "schedule",
                      label: t("p3.history.schedule.title"),
                      disabled: busy,
                    },
                    {
                      id: "lifecycle",
                      label: t(
                        detail.pendingRestores?.some(
                          (item) =>
                            item.scope === "session" &&
                            item.sessionId === session.id,
                        )
                          ? "p5.panel.continueExecutionRestore"
                          : session.archived
                            ? "p5.panel.restoreExecution"
                            : "p5.panel.archiveExecution",
                      ),
                      disabled:
                        busy ||
                        detail.pendingRestores?.some(
                          (item) => item.scope === "project",
                        ) === true ||
                        (session.archived && detail.project.archived),
                    },
                    {
                      id: "delete",
                      label: t("deletion.execution.open"),
                      danger: true,
                      disabled: busy,
                    },
                  ]}
                  onSelect={(id) => {
                    if (busy) return;
                    if (id === "open") onOpenExecution(session);
                    else if (id === "rename") onRename(session);
                    else if (id === "instructions") onOpenInstructions(session);
                    else if (id === "schedule") onOpenSchedule(session);
                    else if (id === "lifecycle") onLifecycle(session);
                    else if (id === "delete") onDelete(session);
                  }}
                />
              </div>
            ))}
          </div>
        )}
      </StatusSegmentedTabs>
      <SessionDeletionResults
        results={detail.deletionResults}
        t={t}
        busy={busy}
        onContinue={onContinueDeletion}
      />
    </section>
  );
}
