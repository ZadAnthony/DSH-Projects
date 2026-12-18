import type { ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import { ErrorState } from "../ui/index.ts";
import type { ProjectWatchInterruption } from "../controller.ts";
import type {
  ProjectDetail,
  ProjectLifecycleActionResult,
  ProjectLifecycleSessionOutcome,
  ProjectSessionRecord,
} from "../../public-types.ts";

type Translate = PropsLocale<"projects">["t"];

/** Shared check confirming a session has an available, timestamped current carrier in the project. */
export function hasAvailableSessionCarrier(
  detail: ProjectDetail,
  session: ProjectSessionRecord | undefined,
  expectedCarrierId?: string,
): session is ProjectSessionRecord {
  if (
    session === undefined ||
    session.hostSessionId.trim() === "" ||
    (expectedCarrierId !== undefined &&
      session.hostSessionId !== expectedCarrierId) ||
    detail.project.sourceLifecycle !== undefined ||
    detail.unavailableSources.some(
      (source) => source.hostSessionId === session.hostSessionId,
    )
  )
    return false;
  const carrier = session.carriers?.find(
    (row) => row.isCurrent && row.hostSessionId === session.hostSessionId,
  );
  return (
    carrier?.sourceKind === "available" &&
    carrier.sessionCreatedAt !== undefined
  );
}

/** Creation can save a real Project before its main carrier is confirmed/readable. */
export function confirmedCreatedMain(
  detail: ProjectDetail,
): ProjectSessionRecord | undefined {
  const main = detail.sessions.find(
    (session) =>
      session.id === detail.project.mainSessionId && session.role === "main",
  );
  return hasAvailableSessionCarrier(detail, main) ? main : undefined;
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
