import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import {
  ActionMenu,
  Button,
  EmptyState,
  ErrorState,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconPlusOutlineRegular,
  IconProjectAddOutlineRegular,
  Input,
  ListRow,
  Menu,
  SegmentedTabs,
  StateDot,
  Tooltip,
} from "../ui/index.ts";
import { formatUiDate } from "../ui/date-format.ts";
import { SessionDeletionResults } from "../SessionDeletionResults.tsx";
import type {
  ProjectDetail,
  ProjectSessionDeletionResult,
  ProjectSessionRecord,
} from "../../public-types.ts";

type Translate = PropsLocale<"projects">["t"];

export interface ExecutionCreationIssue {
  readonly message: string;
  readonly code?: string;
  readonly details?: unknown;
  readonly partial: boolean;
  readonly sessionId?: string;
  readonly carrierId?: string;
  readonly checking?: boolean;
  readonly checkedDetail?: ProjectDetail;
  readonly readError?: string;
  readonly submittedTitle?: string;
}

export function creationError(
  error: unknown,
): Pick<ExecutionCreationIssue, "message" | "code" | "details"> {
  const value =
    error !== null && typeof error === "object"
      ? (error as { message?: unknown; code?: unknown; details?: unknown })
      : undefined;
  return {
    message: typeof value?.message === "string" ? value.message : String(error),
    ...(typeof value?.code === "string" ? { code: value.code } : {}),
    ...(value?.details === undefined ? {} : { details: value.details }),
  };
}

/** Exact confirmed membership permits an explicit open attempt; it does not prove full journal readability. */
function checkedExecutionCreation(
  issue: ExecutionCreationIssue,
): ProjectSessionRecord | undefined {
  const detail = issue.checkedDetail;
  const session = detail?.sessions.find(
    (row) => row.id === issue.sessionId && row.role === "execution",
  );
  if (
    detail === undefined ||
    session === undefined ||
    session.hostSessionId.trim() === "" ||
    (issue.carrierId !== undefined &&
      session.hostSessionId !== issue.carrierId) ||
    detail.project.sourceLifecycle !== undefined ||
    detail.unavailableSources.some(
      (row) => row.hostSessionId === session.hostSessionId,
    )
  )
    return undefined;
  const carrier = session.carriers?.find(
    (row) => row.isCurrent && row.hostSessionId === session.hostSessionId,
  );
  return carrier?.sourceKind === "available" &&
    carrier.sessionCreatedAt !== undefined
    ? session
    : undefined;
}

export function ExecutionCreationNotice({
  issue,
  t,
  busy,
  previous,
  retainedIssue,
  onCheck,
  onViewList,
  onOpen,
  onStartAnother,
}: {
  readonly issue: ExecutionCreationIssue;
  readonly t: Translate;
  readonly busy: boolean;
  readonly previous?: boolean;
  readonly retainedIssue?: ExecutionCreationIssue;
  readonly onStartAnother?: () => void;
  readonly onCheck: () => void;
  readonly onViewList: () => void;
  readonly onOpen: (detail: ProjectDetail, session: ProjectSessionRecord) => void;
}): ReactNode {
  const session = checkedExecutionCreation(issue);
  return (
    <ErrorState
      inline
      title={t("sessions.new.failure")}
      description={
        previous
          ? t("sessions.new.anotherWarning")
          : issue.partial
            ? t("sessions.new.partial")
            : t("sessions.new.failureHelp")
      }
      diagnostic={{
        label: t("sessions.new.details"),
        content: JSON.stringify(
          {
            message: issue.message,
            code: issue.code,
            details: issue.details,
            readError: issue.readError,
            previous:
              retainedIssue === undefined
                ? undefined
                : {
                    message: retainedIssue.message,
                    code: retainedIssue.code,
                    details: retainedIssue.details,
                  },
          },
          null,
          2,
        ),
      }}
    >
      {issue.partial && (
        <>
          <p role="status">
            {issue.checking
              ? t("sessions.new.checking")
              : session === undefined
                ? t("sessions.new.unresolved")
                : t("sessions.new.checked", { name: session.title })}
          </p>
          {issue.readError !== undefined && <p>{t("sessions.new.readFailure")}</p>}
          <div className="dsh-projects__form-actions">
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={busy || issue.checking}
              onClick={onCheck}
            >
              {t("sessions.new.recheck")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              disabled={busy || issue.checking}
              onClick={onViewList}
            >
              {t("sessions.new.viewList")}
            </Button>
            {onStartAnother !== undefined && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={busy || issue.checking}
                onClick={onStartAnother}
              >
                {t("sessions.new.startAnother")}
              </Button>
            )}
            {session !== undefined && (
              <Button
                variant="primary"
                size="sm"
                type="button"
                disabled={busy || issue.checking}
                onClick={() => onOpen(issue.checkedDetail!, session)}
              >
                {t("sessions.new.openExisting")}
              </Button>
            )}
          </div>
        </>
      )}
      {issue.submittedTitle !== undefined && <p>{issue.submittedTitle}</p>}
      {retainedIssue !== undefined && (
        <div role="status">
          <p>{t("sessions.new.anotherWarning")}</p>
          {retainedIssue.submittedTitle !== undefined && (
            <p>{retainedIssue.submittedTitle}</p>
          )}
        </div>
      )}
    </ErrorState>
  );
}

function CreateExecutionSessionForm({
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
    if (
      input !== null &&
      !input.disabled &&
      input.closest("[hidden], [inert], [aria-hidden='true']") === null
    )
      input.focus({ preventScroll: true });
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

export function ExecutionSessionSelector({
  sessions,
  selected,
  t,
  busy,
  onSelect,
  onShowAll,
}: {
  readonly sessions: readonly ProjectSessionRecord[];
  readonly selected: ProjectSessionRecord;
  readonly t: Translate;
  readonly busy: boolean;
  readonly onSelect: (session: ProjectSessionRecord) => void;
  readonly onShowAll: () => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const executions = sessions.filter((session) => session.role === "execution");
  return (
    <Menu
      className="dsh-projects__execution-selector"
      listClassName="dsh-projects__execution-menu"
      open={open}
      portal
      autoFocus
      selectedId={`session:${selected.id}`}
      onClose={() => setOpen(false)}
      items={[
        { id: "all", label: t("sessions.all") },
        ...([false, true] as const).flatMap((archived) => {
          const group = executions.filter(
            (session) => session.archived === archived,
          );
          return group.length === 0
            ? []
            : [
                { type: "separator" as const, id: `separator:${archived}` },
                {
                  type: "label" as const,
                  id: `group:${archived}`,
                  text: t(archived ? "list.filter.archived" : "list.filter.active"),
                },
                ...group.map((session) => ({
                  id: `session:${session.id}`,
                  label: (
                    <>
                      {session.archived
                        ? t("sessions.switch.archived", { name: session.title })
                        : session.title}
                      {session.id === selected.id && (
                        <span className="projects-ui__visually-hidden">
                          {t("sessions.switch.selected")}
                        </span>
                      )}
                    </>
                  ),
                })),
              ];
        }),
      ]}
      onSelect={(id) => {
        flushSync(() => setOpen(false));
        if (id === "all") onShowAll();
        else {
          const session = executions.find(
            (item) => `session:${item.id}` === id,
          );
          if (session !== undefined) onSelect(session);
        }
      }}
      anchor={
        <Button
          className="dsh-projects__execution-trigger"
          variant="ghost"
          size="sm"
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={busy}
          title={selected.title}
          aria-label={t("sessions.switch.current", { name: selected.title })}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="dsh-projects__execution-current-name">
            {selected.title}
          </span>
          <IconChevronDownOutlineRegular size={14} />
        </Button>
      }
    />
  );
}

export function SessionsOverview({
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
  const filterId = useId();
  const createTriggers = useRef<(HTMLButtonElement | null)[]>([]);
  const createOpener = useRef(0);
  const cancelFocus = useRef(false);
  useLayoutEffect(() => {
    if (creatingSession || !cancelFocus.current) return;
    cancelFocus.current = false;
    const trigger =
      createTriggers.current[createOpener.current] ?? createTriggers.current[0];
    if (
      trigger?.isConnected &&
      !trigger.disabled &&
      trigger.closest("[hidden], [inert], [aria-hidden='true']") === null
    )
      trigger.focus({ preventScroll: true });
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
      <SegmentedTabs
        className="dsh-projects__filter"
        label={t("sessions.title")}
        value={archivedList ? "archived" : "active"}
        items={[
          {
            value: "active",
            label: t("list.filter.active"),
            id: `${filterId}-active`,
            panelId: `${filterId}-active-panel`,
          },
          {
            value: "archived",
            label: t("list.filter.archived"),
            id: `${filterId}-archived`,
            panelId: `${filterId}-archived-panel`,
          },
        ]}
        onChange={(value) => setArchivedList(value === "archived")}
      />
      <div
        hidden
        role="tabpanel"
        id={`${filterId}-${archivedList ? "active" : "archived"}-panel`}
        aria-labelledby={`${filterId}-${archivedList ? "active" : "archived"}`}
      />
      <div
        className="dsh-projects__filter-panel"
        role="tabpanel"
        id={`${filterId}-${archivedList ? "archived" : "active"}-panel`}
        aria-labelledby={`${filterId}-${archivedList ? "archived" : "active"}`}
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
      </div>
      <SessionDeletionResults
        results={detail.deletionResults}
        t={t}
        busy={busy}
        onContinue={onContinueDeletion}
      />
    </section>
  );
}

export const ExecutionSessionsView = SessionsOverview;
