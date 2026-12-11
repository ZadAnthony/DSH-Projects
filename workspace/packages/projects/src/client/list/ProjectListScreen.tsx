import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import {
  Button,
  EmptyState,
  ErrorState,
  Feedback,
  IconAction,
  IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular,
  IconEllipsisOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconProjectAddOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  ListRow,
  LoadingState,
  Menu,
  Modal,
  SegmentedTabs,
  StateDot,
  Tag,
  Textarea,
  Tooltip,
} from "../ui/index.ts";
import { formatUiDate } from "../ui/date-format.ts";
import { ProjectSettings } from "../ProjectSettings.tsx";
import type {
  ProjectWatchInterruption,
  ProjectsPanelActions,
} from "../controller.ts";
import type {
  ProjectDetail,
  ProjectLifecycleActionResult,
  ProjectLifecycleSessionOutcome,
  ProjectRecord,
  ProjectSessionRecord,
} from "../../public-types.ts";

type Translate = PropsLocale<"projects">["t"];

export interface ProjectListReadState {
  readonly owner: ProjectsPanelActions["listProjects"];
  readonly request: number;
  readonly projects?: readonly ProjectRecord[];
  readonly loading: boolean;
  readonly failed: boolean;
}

export interface ProjectWorkspaceError {
  readonly reason:
    | "absolute-required"
    | "not-found"
    | "not-directory"
    | "unreadable";
  readonly message: string;
  readonly details?: unknown;
}

function projectWorkspace(project: ProjectRecord, empty: string): string {
  return project.workspace?.path || empty;
}

/** Creation can save a real Project before its main carrier is confirmed/readable. */
export function confirmedCreatedMain(
  detail: ProjectDetail,
): ProjectSessionRecord | undefined {
  const main = detail.sessions.find(
    (session) =>
      session.id === detail.project.mainSessionId && session.role === "main",
  );
  if (
    main === undefined ||
    main.hostSessionId.trim() === "" ||
    detail.project.sourceLifecycle !== undefined ||
    detail.unavailableSources.some(
      (source) => source.hostSessionId === main.hostSessionId,
    )
  )
    return undefined;
  const carrier = main.carriers?.find(
    (row) => row.isCurrent && row.hostSessionId === main.hostSessionId,
  );
  return carrier?.sourceKind === "available" &&
    carrier.sessionCreatedAt !== undefined
    ? main
    : undefined;
}

export function ProjectUpdatesInterrupted({
  value,
  t,
  onReturnToList,
}: {
  readonly value: ProjectWatchInterruption;
  readonly t: Translate;
  readonly onReturnToList?: () => void;
}): ReactNode {
  return (
    <ErrorState
      inline
      title={t("wholeRead.projectUpdates.title")}
      description={t(
        onReturnToList === undefined
          ? "wholeRead.projectUpdates.settingsRecovery"
          : "wholeRead.projectUpdates.previous",
      )}
      diagnostic={
        value.message === undefined
          ? undefined
          : { label: t("wholeRead.projectUpdates.details"), content: value.message }
      }
      retry={onReturnToList}
      retryLabel={t("project.back")}
    >
      {onReturnToList !== undefined && (
        <p>{t("wholeRead.projectUpdates.recovery")}</p>
      )}
    </ErrorState>
  );
}

function lifecycleStageText(
  stage: ProjectLifecycleActionResult["stage"],
  t: Translate,
): string {
  switch (stage) {
    case "complete":
      return t("tool.card.completed");
    case "schedule-preflight":
      return t("p5.panel.lifecycleCheckSchedules");
    case "prepare-archive-targets":
      return t("p5.panel.lifecycleConfirmSessionScope");
    case "stop-current-work":
      return t("p5.panel.lifecycleStopWork");
    case "schedule-post-stop":
      return t("p5.panel.lifecycleRecheckSchedules");
    case "save-project-archive":
      return t("p5.panel.lifecycleSaveArchive");
    case "prepare-project-restore":
      return t("p5.panel.lifecyclePrepareRestore");
    case "save-project-restore":
      return t("p5.panel.lifecycleSaveRestore");
  }
}

function lifecycleOutcomeText(
  outcome: ProjectLifecycleSessionOutcome["quiescence"],
  t: Translate,
): string {
  switch (outcome) {
    case "settled":
      return t("p5.panel.lifecycleWorkStoppedSaved");
    case "no-live-instance":
      return t("p5.panel.lifecycleNoRunningSession");
    case "already-session-archived":
      return t("p5.panel.lifecyclePreviouslyArchived");
    case "unknown":
      return t("p5.panel.lifecycleStopUnconfirmed");
    case "not-checked":
      return t("p5.panel.lifecycleNotStopped");
  }
}

export function ProjectLifecycleReport({
  result,
  t,
}: {
  readonly result: Pick<ProjectLifecycleActionResult, "stage" | "sessions">;
  readonly t: Translate;
}): ReactNode {
  return (
    <section
      className="dsh-projects__lifecycle-report"
      aria-label={t("p5.panel.lifecycleResults")}
    >
      <p>
        {t("p5.panel.lifecycleOperationPrefix")}
        {lifecycleStageText(result.stage, t)}
      </p>
      <ul>
        {result.sessions
          .filter(
            (session) => session.role === "main" || session.role === "execution",
          )
          .map((session: ProjectLifecycleSessionOutcome) => (
            <li key={session.sessionId}>
              {session.role === "main"
                ? t("project.conversation.main")
                : t("project.conversation.execution")}
              {t("p5.common.colon")}
              {lifecycleOutcomeText(session.quiescence, t)}
              {session.reason === undefined
                ? ""
                : t("p5.common.punctuationTemplate1", { value: session.reason })}
            </li>
          ))}
      </ul>
    </section>
  );
}

function workspaceCreationErrorKey(reason: ProjectWorkspaceError["reason"]) {
  return (
    {
      "absolute-required": "create.workspace.error.absoluteRequired",
      "not-found": "create.workspace.error.notFound",
      "not-directory": "create.workspace.error.notDirectory",
      unreadable: "create.workspace.error.unreadable",
    } as const
  )[reason];
}

function ProjectList({
  projects,
  archived,
  nameQuery,
  t,
  busy,
  loading,
  readFailed,
  hasSnapshot,
  pendingRestoreProjectId,
  onRetry,
  onNameQuery,
  onArchiveFilter,
  onOpen,
  onAction,
}: {
  readonly projects: readonly ProjectRecord[];
  readonly archived: boolean;
  readonly nameQuery: string;
  readonly onNameQuery: (value: string) => void;
  readonly t: Translate;
  readonly busy: boolean;
  readonly loading: boolean;
  readonly readFailed: boolean;
  readonly hasSnapshot: boolean;
  readonly pendingRestoreProjectId?: string | undefined;
  readonly onArchiveFilter: (archived: boolean) => void;
  readonly onOpen: (projectId: ProjectRecord["id"]) => void;
  readonly onAction: (
    project: ProjectRecord,
    action: "rename" | "archive" | "restore" | "delete",
  ) => void;
  readonly onRetry: () => void;
}): ReactNode {
  const filterId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const [menuTarget, setMenuTarget] = useState<{
    readonly projectId: string;
    readonly trigger: HTMLButtonElement;
  }>();
  const menuProject =
    menuTarget === undefined
      ? undefined
      : projects.find((project) => project.id === menuTarget.projectId);
  useEffect(() => {
    if (menuTarget !== undefined && menuProject === undefined)
      setMenuTarget(undefined);
  }, [menuTarget, menuProject]);
  const currentFilter = archived ? "archived" : "active";
  const showEmpty =
    projects.length === 0 && hasSnapshot && !loading && !readFailed;
  const searching = nameQuery.trim() !== "";
  return (
    <>
      <div className="dsh-projects__list-tools">
        <div className="dsh-projects__search">
          <Input
            ref={searchInput}
            aria-label={t("list.search.label")}
            value={nameQuery}
            icon={<IconSearchOutlineRegular size={16} />}
            placeholder={t("list.search.placeholder")}
            onChange={(event) => onNameQuery(event.target.value)}
          />
          {nameQuery !== "" && (
            <IconAction
              type="button"
              icon={<IconCloseOutlineRegular size={14} />}
              aria-label={t("list.search.clear")}
              onClick={() => {
                onNameQuery("");
                searchInput.current?.focus();
              }}
            />
          )}
        </div>
        <SegmentedTabs
          className="dsh-projects__filter"
          label={t("list.filter.label")}
          value={currentFilter}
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
          onChange={(value) => onArchiveFilter(value === "archived")}
        />
      </div>
      <div
        hidden
        role="tabpanel"
        id={`${filterId}-${archived ? "active" : "archived"}-panel`}
        aria-labelledby={`${filterId}-${archived ? "active" : "archived"}`}
      />
      <div
        className="dsh-projects__filter-panel"
        role="tabpanel"
        aria-busy={loading || undefined}
        id={`${filterId}-${currentFilter}-panel`}
        aria-labelledby={`${filterId}-${currentFilter}`}
      >
        {readFailed && (
          <ErrorState
            title={t("list.error")}
            description={
              hasSnapshot ? t("whole.panel.projectListPrevious") : undefined
            }
            {...(loading ? {} : { retry: onRetry })}
            retryLabel={t("list.retry")}
          />
        )}
        {loading && <LoadingState label={t("list.loading")} rows={1} />}
        <div role="status" aria-live="polite" aria-atomic="true">
          {showEmpty && searching && (
            <EmptyState
              icon={<IconProjectAddOutlineRegular size={32} />}
              title={t("list.search.empty.title")}
              description={t("list.search.empty.description")}
            />
          )}
        </div>
        {projects.length === 0 ? (
          showEmpty &&
          !searching && (
            <EmptyState
              icon={<IconProjectAddOutlineRegular size={32} />}
              title={t(
                archived ? "list.archived.empty.title" : "list.empty.title",
              )}
              description={t(
                archived
                  ? "list.archived.empty.description"
                  : "list.empty.description",
              )}
            />
          )
        ) : (
          <Menu
            className="dsh-projects__project-list-menu"
            open={menuProject !== undefined}
            portal
            autoFocus
            align="end"
            anchorRef={{
              current:
                menuTarget?.trigger.isConnected === true
                  ? menuTarget.trigger
                  : null,
            }}
            items={
              menuProject === undefined
                ? []
                : [
                    {
                      id: "rename",
                      label: t("project.rename"),
                      disabled:
                        busy || menuProject.sourceLifecycle !== undefined,
                    },
                    {
                      id: "lifecycle",
                      label: t(
                        pendingRestoreProjectId === menuProject.id
                          ? "p5.panel.continueProjectRestore"
                          : menuProject.archived
                            ? "p5.panel.restoreProject"
                            : "p5.panel.archiveProject",
                      ),
                      disabled:
                        busy || menuProject.sourceLifecycle !== undefined,
                    },
                    {
                      id: "delete",
                      label: t("deletion.project.open"),
                      danger: true,
                      disabled:
                        busy || menuProject.sourceLifecycle !== undefined,
                    },
                  ]
            }
            onClose={() => setMenuTarget(undefined)}
            onSelect={(id) => {
              if (
                menuProject === undefined ||
                busy ||
                menuProject.sourceLifecycle !== undefined ||
                menuTarget?.trigger.disabled
              )
                return;
              menuTarget?.trigger.focus();
              flushSync(() => setMenuTarget(undefined));
              if (id === "rename" || id === "delete") onAction(menuProject, id);
              else if (id === "lifecycle")
                onAction(
                  menuProject,
                  menuProject.archived ||
                    pendingRestoreProjectId === menuProject.id
                    ? "restore"
                    : "archive",
                );
            }}
            anchor={
              <div className="dsh-projects__projects">
                {projects.map((project) => {
                  const label = t("whole.panel.projectMenu", {
                    name: project.name,
                  });
                  return (
                    <div
                      key={project.id}
                      className="dsh-projects__project-row-shell"
                    >
                      <ListRow
                        className="dsh-projects__project-card"
                        data-archived={project.archived}
                        aria-label={t("list.open", { name: project.name })}
                        onClick={() => {
                          setMenuTarget(undefined);
                          onOpen(project.id);
                        }}
                        icon={<IconProjectAddOutlineRegular size={24} />}
                        trailing={
                          <>
                            <span className="dsh-projects__project-meta">
                              <time dateTime={project.updatedAt}>
                                {formatUiDate(project.updatedAt, t, {
                                  dateOnly: true,
                                })}
                              </time>
                            </span>
                            <span
                              className="dsh-projects__entry-arrow"
                              aria-hidden="true"
                            >
                              <IconChevronLeftOutlineRegular size={18} />
                            </span>
                          </>
                        }
                      >
                        <Tooltip label={project.name}>
                          <span className="dsh-projects__project-name projects-ui__list-title">
                            {project.name}
                            {project.archived && (
                              <Tag tone="quiet">{t("list.archived.tag")}</Tag>
                            )}
                          </span>
                        </Tooltip>
                        <Tooltip
                          label={projectWorkspace(
                            project,
                            t("project.workspace.empty"),
                          )}
                        >
                          <span className="dsh-projects__project-workspace projects-ui__list-description">
                            {project.workspace?.path
                              .replaceAll("\\", "/")
                              .replace(/\/$/, "")
                              .split("/")
                              .at(-1) || t("project.workspace.empty")}
                          </span>
                        </Tooltip>
                        {project.sourceLifecycle !== undefined && (
                          <span className="dsh-projects__project-state">
                            {t("list.deletion.pending")}
                          </span>
                        )}
                      </ListRow>
                      <IconAction
                        className="projects-ui__action-menu-trigger"
                        aria-label={label}
                        title={label}
                        aria-haspopup="menu"
                        aria-expanded={menuProject?.id === project.id}
                        icon={<IconEllipsisOutlineRegular />}
                        onClick={(event) => {
                          const trigger = event.currentTarget;
                          if (menuTarget?.projectId === project.id) {
                            trigger.focus();
                            setMenuTarget(undefined);
                            return;
                          }
                          // Reopen the same native Menu so its own effects capture this exact
                          // trigger and restart keyboard entry after a switch between rows.
                          if (menuTarget !== undefined)
                            flushSync(() => setMenuTarget(undefined));
                          trigger.focus();
                          setMenuTarget({ projectId: project.id, trigger });
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            }
          />
        )}
      </div>
    </>
  );
}

function CreateProjectForm({
  t,
  busy,
  error,
  errorDetails,
  workspaceError,
  onWorkspaceChange,
  onSubmit,
  onCancel,
  pickWorkspaceDirectory,
}: {
  readonly t: Translate;
  readonly busy: boolean;
  readonly pickWorkspaceDirectory?: (() => Promise<string | null>) | undefined;
  readonly error?: string | undefined;
  readonly errorDetails?: string | undefined;
  readonly workspaceError?: ProjectWorkspaceError | undefined;
  readonly onWorkspaceChange: () => void;
  readonly onSubmit: (input: {
    readonly name: string;
    readonly instructions: string;
    readonly workspace: string;
  }) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const workspaceFieldId = useId();
  const nameFieldId = useId();
  const instructionsFieldId = useId();
  const instructionsHelpId = useId();
  const formId = useId();
  const nameErrorId = useId();
  const workspaceErrorId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const workspaceInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const input = workspaceInput.current;
    if (
      workspaceError !== undefined &&
      !busy &&
      input?.isConnected &&
      input.closest("[hidden], [inert], [aria-hidden='true']") === null
    )
      input.focus({ preventScroll: true });
  }, [workspaceError, busy]);
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [nameInvalid, setNameInvalid] = useState(false);
  const [workspace, setWorkspace] = useState("");
  const [discardOpen, setDiscardOpen] = useState(false);
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [directoryError, setDirectoryError] = useState<string>();
  const directoryRequest = useRef(0);
  useEffect(
    () => () => {
      directoryRequest.current++;
    },
    [],
  );
  const chooseDirectory = async (): Promise<void> => {
    if (pickWorkspaceDirectory === undefined || busy || choosingDirectory)
      return;
    const request = ++directoryRequest.current;
    setChoosingDirectory(true);
    setDirectoryError(undefined);
    try {
      const path = await pickWorkspaceDirectory();
      if (request === directoryRequest.current && path !== null) {
        setWorkspace(path);
        onWorkspaceChange();
      }
    } catch {
      if (request === directoryRequest.current)
        setDirectoryError(t("create.workspace.choose.error"));
    } finally {
      if (request === directoryRequest.current) setChoosingDirectory(false);
    }
  };
  const requestClose = (): void => {
    if (busy) return;
    if (name !== "" || instructions !== "" || workspace !== "")
      setDiscardOpen(true);
    else onCancel();
  };
  return (
    <>
      <Modal
        open
        title={t("create.title")}
        closeLabel={t("create.cancel")}
        onClose={requestClose}
        className="dsh-projects__create-dialog"
        contentClassName="dsh-projects__create-content"
        footer={
          <>
            <Button
              variant="outline"
              size="md"
              type="button"
              disabled={busy}
              onClick={requestClose}
            >
              {t("create.cancel")}
            </Button>
            <Button
              variant="primary"
              size="md"
              type="submit"
              form={formId}
              disabled={busy}
            >
              {busy && <StateDot state="ongoing" />}
              {t("create.submit")}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className="dsp-form-section dsh-projects__create-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            if (name.trim() === "") {
              setNameInvalid(true);
              nameInput.current?.focus();
              return;
            }
            setNameInvalid(false);
            onSubmit({ name, instructions, workspace });
          }}
        >
          {error !== undefined && (
            <ErrorState
              inline
              title={error}
              diagnostic={
                errorDetails === undefined
                  ? undefined
                  : { label: t("create.errorDetails"), content: errorDetails }
              }
            />
          )}
          <div className="dsh-projects__field dsp-field">
            <label htmlFor={nameFieldId}>{t("create.name.label")}</label>
            <Input
              id={nameFieldId}
              ref={nameInput}
              data-modal-autofocus
              required
              aria-invalid={nameInvalid || undefined}
              aria-describedby={nameInvalid ? nameErrorId : undefined}
              value={name}
              placeholder={t("create.name.placeholder")}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value);
                if (event.target.value.trim() !== "") setNameInvalid(false);
              }}
            />
            {nameInvalid && (
              <span
                id={nameErrorId}
                className="projects-ui__field-error"
                role="alert"
              >
                {t("whole.panel.projectNameRequired")}
              </span>
            )}
          </div>
          <div className="dsh-projects__field dsp-field">
            <label htmlFor={instructionsFieldId}>
              {t("create.instructions.label")}
            </label>
            <Textarea
              id={instructionsFieldId}
              rows={6}
              value={instructions}
              disabled={busy}
              aria-describedby={instructionsHelpId}
              placeholder={t("create.instructions.placeholder")}
              onChange={(event) => setInstructions(event.target.value)}
            />
            <small id={instructionsHelpId}>
              {t("create.instructions.note")}
            </small>
          </div>
          <div className="dsh-projects__field dsp-field">
            <label htmlFor={workspaceFieldId}>
              {t("create.workspace.label")}
            </label>
            <span className="dsh-projects__workspace-picker">
              {pickWorkspaceDirectory !== undefined && (
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  icon={<IconFolderOpenOutlineRegular size={16} />}
                  disabled={busy || choosingDirectory}
                  onClick={() => {
                    void chooseDirectory();
                  }}
                >
                  {t(
                    choosingDirectory
                      ? "create.workspace.choosing"
                      : "create.workspace.choose",
                  )}
                </Button>
              )}
              <Input
                id={workspaceFieldId}
                ref={workspaceInput}
                aria-invalid={workspaceError !== undefined || undefined}
                aria-describedby={
                  workspaceError === undefined ? undefined : workspaceErrorId
                }
                value={workspace}
                placeholder={t("create.workspace.placeholder")}
                disabled={busy}
                onChange={(event) => {
                  setWorkspace(event.target.value);
                  onWorkspaceChange();
                }}
              />
            </span>
            {workspaceError !== undefined && (
              <ErrorState
                inline
                id={workspaceErrorId}
                title={t(workspaceCreationErrorKey(workspaceError.reason))}
                diagnostic={{
                  label: t("create.errorDetails"),
                  content: JSON.stringify(
                    {
                      message: workspaceError.message,
                      details: workspaceError.details,
                    },
                    null,
                    2,
                  ),
                }}
              />
            )}
            {directoryError !== undefined && (
              <ErrorState inline title={directoryError} />
            )}
            <span className="dsh-projects__hint">
              {t("create.workspace.note")}
            </span>
          </div>
        </form>
      </Modal>
      {discardOpen && (
        <Modal
          open
          title={t("create.discard.title")}
          description={t("create.discard.description")}
          closeLabel={t("create.discard.keep")}
          onClose={() => setDiscardOpen(false)}
          footer={
            <>
              <Button
                variant="ghost"
                size="md"
                type="button"
                data-modal-autofocus
                onClick={() => setDiscardOpen(false)}
              >
                {t("create.discard.keep")}
              </Button>
              <Button
                variant="primary"
                size="md"
                type="button"
                onClick={onCancel}
              >
                {t("create.discard.submit")}
              </Button>
            </>
          }
        />
      )}
    </>
  );
}

export function ProjectListScreen({
  operationDialogs,
  settingsWindow,
  projectDetail,
  listActionProjectId,
  projectWatchInterruption,
  settingsActions,
  pickWorkspaceDirectory,
  readProjectForSettings,
  onCloseSettings,
  onOpenProject,
  onOpenProjectListAction,
  currentListRead,
  showArchivedProjects,
  onArchiveFilter,
  projectNameQuery,
  onNameQuery,
  showCreate,
  onOpenCreate,
  onCancelCreate,
  onCreateProject,
  busy,
  lifecycleBusy,
  renameBusy,
  error,
  projectCreationErrorDetails,
  projectWorkspaceError,
  onClearWorkspaceError,
  warning,
  lifecycleNotice,
  projectLifecycleResult,
  onRetryList,
  t,
}: {
  readonly operationDialogs: ReactNode;
  readonly settingsWindow?:
    | {
        readonly page?: "general" | "memory" | "execution" | "usage";
        readonly sessionId?: string;
        readonly memoryId?: string;
        readonly nameEditing?: boolean;
      }
    | undefined;
  readonly projectDetail?: ProjectDetail | undefined;
  readonly listActionProjectId?: string | undefined;
  readonly projectWatchInterruption?: ProjectWatchInterruption | undefined;
  readonly settingsActions: ComponentProps<typeof ProjectSettings>["actions"];
  readonly pickWorkspaceDirectory?: (() => Promise<string | null>) | undefined;
  readonly readProjectForSettings: (projectId: string) => Promise<ProjectDetail>;
  readonly onCloseSettings: () => void;
  readonly onOpenProject: (
    projectId: ProjectRecord["id"],
    executionSessionId?: string,
  ) => void;
  readonly onOpenProjectListAction: (
    project: ProjectRecord,
    action: "rename" | "archive" | "restore" | "delete",
  ) => void;
  readonly currentListRead: ProjectListReadState;
  readonly showArchivedProjects: boolean;
  readonly onArchiveFilter: (archived: boolean) => void;
  readonly projectNameQuery: string;
  readonly onNameQuery: (value: string) => void;
  readonly showCreate: boolean;
  readonly onOpenCreate: () => void;
  readonly onCancelCreate: () => void;
  readonly onCreateProject: (input: {
    readonly name: string;
    readonly instructions: string;
    readonly workspace: string;
  }) => void;
  readonly busy: boolean;
  readonly lifecycleBusy: boolean;
  readonly renameBusy: boolean;
  readonly error?: string | undefined;
  readonly projectCreationErrorDetails?: string | undefined;
  readonly projectWorkspaceError?: ProjectWorkspaceError | undefined;
  readonly onClearWorkspaceError: () => void;
  readonly warning?: string | undefined;
  readonly lifecycleNotice?: string | undefined;
  readonly projectLifecycleResult?:
    | Pick<ProjectLifecycleActionResult, "stage" | "sessions">
    | undefined;
  readonly onRetryList: () => void;
  readonly t: Translate;
}): ReactNode {
  return (
    <main className="dsh-projects dsp-theme">
      {operationDialogs}
      {settingsWindow !== undefined &&
        projectDetail !== undefined &&
        listActionProjectId === projectDetail.project.id && (
          <ProjectSettings
            runtimeNotice={
              projectWatchInterruption?.projectId === projectDetail.project.id ? (
                <ProjectUpdatesInterrupted
                  value={projectWatchInterruption}
                  t={t}
                />
              ) : undefined
            }
            detail={projectDetail}
            translate={t}
            actions={settingsActions}
            initialPage={settingsWindow.page}
            pickWorkspaceDirectory={pickWorkspaceDirectory}
            readProject={readProjectForSettings}
            initialNameEditing={settingsWindow.nameEditing}
            onClose={onCloseSettings}
            onOpenNativeModel={(sessionId) => {
              onOpenProject(
                projectDetail.project.id,
                projectDetail.sessions.find((session) => session.id === sessionId)
                  ?.role === "execution"
                  ? sessionId
                  : undefined,
              );
            }}
          />
        )}
      <div className="dsh-projects__list-page">
        <div className="dsh-projects__list-column">
          <header className="dsh-projects__page-head">
            <div>
              <h1>{t("list.title")}</h1>
              <p className="dsh-projects__copy">{t("list.description")}</p>
            </div>
            <Button
              variant="primary"
              size="md"
              icon={<IconProjectAddOutlineRegular size={16} />}
              onClick={onOpenCreate}
            >
              {t("create.open")}
            </Button>
          </header>
          {error !== undefined && !showCreate && (
            <ErrorState
              title={error}
              {...(busy ? {} : { retry: onRetryList })}
              retryLabel={t("list.retry")}
            />
          )}
          {warning !== undefined && (
            <>
              <Feedback
                key={warning}
                text={warning}
                tone="warning"
                onDone={() => {}}
              />
              <p className="dsh-projects__operation-result" role="alert">
                <StateDot state="warning" />
                {warning}
              </p>
            </>
          )}
          {lifecycleNotice !== undefined && (
            <>
              <Feedback
                key={lifecycleNotice}
                text={lifecycleNotice}
                tone="info"
                onDone={() => {}}
              />
              <p className="dsh-projects__operation-result" role="status">
                {lifecycleNotice}
              </p>
            </>
          )}
          {projectLifecycleResult !== undefined && (
            <ProjectLifecycleReport t={t} result={projectLifecycleResult} />
          )}
          {showCreate && (
            <CreateProjectForm
              t={t}
              busy={busy}
              error={error}
              errorDetails={projectCreationErrorDetails}
              workspaceError={projectWorkspaceError}
              onWorkspaceChange={onClearWorkspaceError}
              pickWorkspaceDirectory={pickWorkspaceDirectory}
              onSubmit={onCreateProject}
              onCancel={onCancelCreate}
            />
          )}
          {busy && !showCreate && !currentListRead.loading && (
            <LoadingState label={t("list.loading")} rows={1} />
          )}
          <ProjectList
            projects={(currentListRead.projects ?? []).filter(
              (project) =>
                project.sourceLifecycle?.kind !== "deleted" &&
                (project.sourceLifecycle !== undefined ||
                  project.archived === showArchivedProjects) &&
                project.name
                  .toLocaleLowerCase()
                  .includes(projectNameQuery.trim().toLocaleLowerCase()),
            )}
            archived={showArchivedProjects}
            nameQuery={projectNameQuery}
            busy={busy || lifecycleBusy || renameBusy}
            loading={currentListRead.loading}
            readFailed={currentListRead.failed}
            hasSnapshot={currentListRead.projects !== undefined}
            onRetry={onRetryList}
            pendingRestoreProjectId={
              projectDetail?.pendingRestores?.some(
                (item) => item.scope === "project",
              )
                ? projectDetail.project.id
                : undefined
            }
            onNameQuery={onNameQuery}
            t={t}
            onArchiveFilter={onArchiveFilter}
            onOpen={(projectId) => {
              onOpenProject(projectId);
            }}
            onAction={onOpenProjectListAction}
          />
        </div>
      </div>
    </main>
  );
}
