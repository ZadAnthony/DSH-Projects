import { memo, type ReactNode } from "react";
import {
  ActionMenu,
  ErrorState,
  Feedback,
  IconAction,
  IconChevronLeftOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconSettingsOutlineRegular,
  StateDot,
  Tooltip,
} from "../ui/index.ts";
import {
  ProjectLifecycleReport,
  ProjectUpdatesInterrupted,
} from "../list/ProjectLifecycleReport.tsx";
import { useWorkspaceActions, useWorkspaceCore } from "./WorkspaceContext.tsx";

export interface WorkspaceHeaderProps {
  readonly overviewOpen: boolean;
}

export const WorkspaceHeader = memo(function WorkspaceHeader({
  overviewOpen,
}: WorkspaceHeaderProps): ReactNode {
  const {
    detail,
    error,
    warning,
    busy,
    lifecycleBusy,
    lifecycleNotice,
    projectLifecycleResult,
    projectWatchInterruption,
    pendingProjectRestore,
  } = useWorkspaceCore();
  const {
    sideTabsId,
    overviewTrigger,
    onToggleGlobalSidebar,
    onReturnToList,
    onOpenProject,
    onToggleOverview,
    onOpenSettings,
    onProjectLifecycle,
    onDeleteProject,
    t,
  } = useWorkspaceActions();

  return (
    <>
      {error !== undefined && (
        <>
          <Feedback key={error} text={error} tone="error" onDone={() => {}} />
          <ErrorState
            title={error}
            {...(busy || lifecycleBusy
              ? {}
              : {
                  retry: () => {
                    onOpenProject(detail.project.id);
                  },
                })}
            retryLabel={t("list.retry")}
          />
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
      {warning !== undefined && (
        <>
          <Feedback
            key={warning}
            text={t("create.partialWarning", { value: warning })}
            tone="warning"
            onDone={() => {}}
          />
          <p className="dsh-projects__operation-result" role="alert">
            <StateDot state="warning" />
            {t("create.partialWarning", { value: warning })}
          </p>
        </>
      )}
      {projectWatchInterruption?.projectId === detail.project.id && (
        <ProjectUpdatesInterrupted
          value={projectWatchInterruption}
          t={t}
          onReturnToList={onReturnToList}
        />
      )}
      <header className="dsh-projects__project-head">
        <div className="dsh-projects__project-ident">
          {onToggleGlobalSidebar !== undefined && (
            <Tooltip label={t("project.navigation.open")}>
              <IconAction
                className="dsh-projects__global-navigation"
                icon={<IconPanelLeftOutlineRegular size={14} />}
                aria-label={t("project.navigation.open")}
                onClick={onToggleGlobalSidebar}
              />
            </Tooltip>
          )}
          <Tooltip label={t("project.back")}>
            <IconAction
              icon={<IconChevronLeftOutlineRegular size={14} />}
              aria-label={t("project.back")}
              onClick={onReturnToList}
            />
          </Tooltip>
          <Tooltip label={detail.project.name}>
            <h1 className="dsh-projects__project-title">
              {detail.project.name}
            </h1>
          </Tooltip>
        </div>
        <nav
          className="dsh-projects__project-actions"
          aria-label={t("project.actions.label")}
        >
          <Tooltip
            label={
              overviewOpen
                ? t("project.overview.close")
                : t("project.overview.open")
            }
          >
            <IconAction
              ref={overviewTrigger}
              className="dsh-projects__overview-trigger"
              aria-expanded={overviewOpen}
              aria-controls={`${sideTabsId}-sidebar`}
              icon={
                <IconPanelLeftOutlineRegular
                  size={16}
                  className="dsh-projects__overview-icon"
                />
              }
              aria-label={
                overviewOpen
                  ? t("project.overview.close")
                  : t("project.overview.open")
              }
              onClick={onToggleOverview}
            />
          </Tooltip>
          <Tooltip label={t("project.settings.open")}>
            <IconAction
              icon={<IconSettingsOutlineRegular size={16} />}
              aria-label={t("project.settings.open")}
              onClick={onOpenSettings}
            />
          </Tooltip>
          <Tooltip label={t("project.lifecycle.scope")}>
            <span>
              <ActionMenu
                className="dsh-projects__project-more"
                label={t("project.more")}
                items={[
                  { id: "rename", label: t("project.rename") },
                  {
                    id: "lifecycle",
                    label: pendingProjectRestore
                      ? t("p5.panel.continueProjectRestore")
                      : detail.project.archived
                        ? t("p5.panel.restoreProject")
                        : t("p5.panel.archiveProject"),
                    disabled: lifecycleBusy,
                  },
                  {
                    id: "delete",
                    label: t("deletion.project.open"),
                    danger: true,
                    disabled: lifecycleBusy,
                  },
                ]}
                onSelect={(id) => {
                  if (id === "rename") onOpenSettings();
                  else if (id === "lifecycle") onProjectLifecycle();
                  else if (id === "delete") onDeleteProject();
                }}
              />
            </span>
          </Tooltip>
        </nav>
      </header>
    </>
  );
});
