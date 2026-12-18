import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import {
  EmptyState,
  ErrorState,
  IconAction,
  IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular,
  IconEllipsisOutlineRegular,
  IconProjectAddOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  ListRow,
  LoadingState,
  Menu,
  StatusSegmentedTabs,
  Tag,
  Tooltip,
} from "../ui/index.ts";
import { formatUiDate } from "../ui/date-format.ts";
import type { ProjectsPanelActions } from "../controller.ts";
import type { ProjectRecord } from "../../public-types.ts";

type Translate = PropsLocale<"projects">["t"];

export interface ProjectListReadState {
  readonly owner: ProjectsPanelActions["listProjects"];
  readonly request: number;
  readonly projects?: readonly ProjectRecord[];
  readonly loading: boolean;
  readonly failed: boolean;
}

function projectWorkspace(project: ProjectRecord, empty: string): string {
  return project.workspace?.path || empty;
}

export function ProjectList({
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
    <StatusSegmentedTabs
      label={t("list.filter.label")}
      value={currentFilter}
      activeLabel={t("list.filter.active")}
      archivedLabel={t("list.filter.archived")}
      onChange={(value) => onArchiveFilter(value === "archived")}
      toolbarClassName="dsh-projects__list-tools"
      toolbarLeading={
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
      }
      panelBusy={loading || undefined}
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
    </StatusSegmentedTabs>
  );
}
