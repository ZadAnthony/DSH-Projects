import { useMemo, type ComponentProps, type ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import {
  Button,
  ErrorBoundary,
  ErrorState,
  Feedback,
  IconProjectAddOutlineRegular,
  LoadingState,
  StateDot,
} from "../ui/index.ts";
import { ProjectSettings } from "../ProjectSettings.tsx";
import type { ProjectWatchInterruption } from "../controller.ts";
import type {
  ProjectDetail,
  ProjectLifecycleActionResult,
  ProjectRecord,
} from "../../public-types.ts";
import {
  ProjectLifecycleReport,
  ProjectUpdatesInterrupted,
  confirmedCreatedMain,
} from "./ProjectLifecycleReport.tsx";
import {
  CreateProjectForm,
  type ProjectWorkspaceError,
} from "./CreateProjectForm.tsx";
import { ProjectList, type ProjectListReadState } from "./ProjectList.tsx";

export {
  CreateProjectForm,
  ProjectLifecycleReport,
  ProjectList,
  ProjectUpdatesInterrupted,
  confirmedCreatedMain,
  type ProjectListReadState,
  type ProjectWorkspaceError,
};

type Translate = PropsLocale<"projects">["t"];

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
  const filteredProjects = useMemo(() => {
    const normalizedQuery = projectNameQuery.trim().toLocaleLowerCase();
    return (currentListRead.projects ?? []).filter(
      (project) =>
        project.sourceLifecycle?.kind !== "deleted" &&
        (project.sourceLifecycle !== undefined ||
          project.archived === showArchivedProjects) &&
        project.name.toLocaleLowerCase().includes(normalizedQuery),
    );
  }, [currentListRead.projects, showArchivedProjects, projectNameQuery]);

  const pendingRestoreProjectId = projectDetail?.pendingRestores?.some(
    (item) => item.scope === "project",
  )
    ? projectDetail.project.id
    : undefined;

  return (
    <main className="dsh-projects dsp-theme">
      {operationDialogs}
      {settingsWindow !== undefined &&
        projectDetail !== undefined &&
        listActionProjectId === projectDetail.project.id && (
          <ErrorBoundary
            resetKey={`${projectDetail.project.id}:${settingsWindow.page ?? "general"}`}
            translate={t}
            scope="project-settings"
            onReset={onCloseSettings}
          >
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
          </ErrorBoundary>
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
            projects={filteredProjects}
            archived={showArchivedProjects}
            nameQuery={projectNameQuery}
            busy={busy || lifecycleBusy || renameBusy}
            loading={currentListRead.loading}
            readFailed={currentListRead.failed}
            hasSnapshot={currentListRead.projects !== undefined}
            onRetry={onRetryList}
            pendingRestoreProjectId={pendingRestoreProjectId}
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
