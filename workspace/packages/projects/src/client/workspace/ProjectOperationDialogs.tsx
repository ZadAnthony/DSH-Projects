import type { ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import type { ProjectDetail } from "../../public-types.ts";
import {
  Button,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  StateDot,
} from "../ui/index.ts";
import {
  DeletionConfirmation,
  ProjectDeletionResult,
} from "../SessionDeletionResults.tsx";
import type { useProjectLifecycleDialogs } from "../hooks/useProjectLifecycleDialogs.ts";

type Translate = PropsLocale<"projects">["t"];
type LifecycleDialogs = ReturnType<typeof useProjectLifecycleDialogs>;

export function ProjectOperationDialogs({
  projectDetail,
  lifecycle,
  t,
}: {
  readonly projectDetail: ProjectDetail | undefined;
  readonly lifecycle: LifecycleDialogs;
  readonly t: Translate;
}): ReactNode {
  return (
    <>
      {lifecycle.deletionConfirmation !== undefined && (
        <Modal
          open
          className="dsp-theme dsh-projects__confirmation"
          title={t("deletion.confirm.title", {
            name: lifecycle.deletionConfirmation.name,
          })}
          closeLabel={t("deletion.cancel")}
          onClose={() => lifecycle.setDeletionConfirmation(undefined)}
        >
          <DeletionConfirmation
            target={lifecycle.deletionConfirmation}
            t={t}
            onCancel={() => lifecycle.setDeletionConfirmation(undefined)}
            onConfirm={() =>
              lifecycle.beginDeletion(lifecycle.deletionConfirmation!)
            }
          />
        </Modal>
      )}
      {lifecycle.archiveConfirmation !== undefined &&
        lifecycle.archiveConfirmation.projectId === projectDetail?.project.id &&
        (lifecycle.archiveConfirmation.kind === "project" ||
          projectDetail.sessions.some(
            (session) =>
              session.id === lifecycle.archiveConfirmation?.sessionId &&
              session.role === "execution",
          )) && (
          <Modal
            open
            className="dsh-projects__confirmation"
            title={t(
              lifecycle.archiveConfirmation.kind === "project"
                ? "project.archive.confirm.title"
                : "sessions.archive.confirm.title",
              { name: lifecycle.archiveConfirmation.name },
            )}
            description={t(
              lifecycle.archiveConfirmation.kind === "project"
                ? "project.archive.confirm.description"
                : "sessions.archive.confirm.description",
            )}
            closeLabel={t("deletion.cancel")}
            onClose={() => lifecycle.setArchiveConfirmation(undefined)}
            footer={
              <>
                <Button
                  variant="ghost"
                  size="md"
                  type="button"
                  data-modal-autofocus
                  onClick={() => lifecycle.setArchiveConfirmation(undefined)}
                >
                  {t("deletion.cancel")}
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  type="button"
                  disabled={lifecycle.lifecycleBusy}
                  onClick={() => {
                    const target = lifecycle.archiveConfirmation!;
                    lifecycle.setArchiveConfirmation(undefined);
                    if (target.kind === "project")
                      void lifecycle.changeProjectLifecycle(
                        "archive",
                        projectDetail,
                      );
                    else
                      void lifecycle.changeLifecycle(
                        "archive",
                        target.sessionId,
                      );
                  }}
                >
                  {t("archive.confirm.submit")}
                </Button>
              </>
            }
          />
        )}
      {lifecycle.renameDraft !== undefined &&
        lifecycle.renameDraft.projectId === projectDetail?.project.id &&
        projectDetail.sessions.some(
          (session) =>
            session.id === lifecycle.renameDraft?.sessionId &&
            session.role === "execution",
        ) && (
          <Modal
            open
            title={t("p5.panel.renameExecutionSession")}
            closeLabel={t("p5.panel.cancelRename")}
            onClose={() => {
              if (!lifecycle.renameBusy) {
                lifecycle.setRenameDraft(undefined);
                lifecycle.setRenameNotice("");
              }
            }}
          >
            <form
              aria-label={t("p5.panel.renameExecutionSession")}
              className="dsp-form-section"
              onSubmit={(event) => {
                void lifecycle.saveExecutionName(event);
              }}
            >
              <label className="dsp-field">
                {t("p5.panel.executionSessionName")}
                <Input
                  aria-label={t("p5.panel.executionSessionName")}
                  data-modal-autofocus
                  value={lifecycle.renameDraft.title}
                  disabled={lifecycle.renameBusy}
                  onChange={(event) =>
                    lifecycle.setRenameDraft((previous) =>
                      previous === undefined
                        ? undefined
                        : { ...previous, title: event.target.value },
                    )
                  }
                />
              </label>
              {lifecycle.renameNotice !== "" && (
                <ErrorState inline title={lifecycle.renameNotice} />
              )}
              <div className="dsh-projects__form-actions">
                <Button
                  variant="ghost"
                  size="md"
                  type="button"
                  disabled={lifecycle.renameBusy}
                  onClick={() => {
                    lifecycle.setRenameDraft(undefined);
                    lifecycle.setRenameNotice("");
                  }}
                >
                  {t("p5.panel.cancelRename")}
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  type="submit"
                  disabled={lifecycle.renameBusy}
                >
                  {lifecycle.renameBusy && <StateDot state="ongoing" />}
                  {lifecycle.renameBusy
                    ? t("p3.settings.saving")
                    : t("p5.panel.saveSessionName")}
                </Button>
              </div>
            </form>
          </Modal>
        )}
    </>
  );
}

export function ProjectDeletionScreen({
  detail,
  error,
  lifecycle,
  onReturnToList,
  onRefreshProject,
  t,
}: {
  readonly detail: ProjectDetail;
  readonly error: string | undefined;
  readonly lifecycle: LifecycleDialogs;
  readonly onReturnToList: () => void;
  readonly onRefreshProject: (projectId: string) => void;
  readonly t: Translate;
}): ReactNode {
  return (
    <main className="dsh-projects dsp-theme">
      <div className="dsh-projects__list-page">
        <div className="dsh-projects__list-column dsh-projects__deletion-page">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={onReturnToList}
          >
            {t("project.back")}
          </Button>
          <header className="dsh-projects__page-head">
            <div>
              <p className="dsh-projects__eyebrow">
                {t("p5.panel.projectDeletionResults")}
              </p>
              <h1>{detail.project.name}</h1>
            </div>
          </header>
          {error !== undefined && (
            <ErrorState
              title={error}
              {...(lifecycle.lifecycleBusy
                ? {}
                : {
                    retry: () => {
                      onRefreshProject(detail.project.id);
                    },
                  })}
              retryLabel={t("deletion.refresh")}
            />
          )}
          {detail.project.sourceLifecycle === undefined ? (
            lifecycle.lifecycleBusy ? (
              <LoadingState label={t("deletion.processing")} rows={1} />
            ) : (
              <ErrorState title={t("deletion.error")} />
            )
          ) : (
            <ProjectDeletionResult
              project={detail.project}
              results={detail.deletionResults}
              t={t}
              busy={lifecycle.lifecycleBusy}
              onContinue={() =>
                lifecycle.beginDeletion({
                  kind: "project",
                  projectId: detail.project.id,
                  name: detail.project.name,
                  expectedRevision: detail.project.revision,
                })
              }
            />
          )}
          {!lifecycle.lifecycleBusy && (
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => {
                onRefreshProject(detail.project.id);
              }}
            >
              {t("deletion.refresh")}
            </Button>
          )}
        </div>
      </div>
    </main>
  );
}
