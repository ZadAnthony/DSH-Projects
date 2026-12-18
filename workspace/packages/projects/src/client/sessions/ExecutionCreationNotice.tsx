import type { ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import { Button, ErrorState } from "../ui/index.ts";
import { hasAvailableSessionCarrier } from "../list/ProjectLifecycleReport.tsx";
import type {
  ProjectDetail,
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
export function checkedExecutionCreation(
  issue: ExecutionCreationIssue,
): ProjectSessionRecord | undefined {
  const detail = issue.checkedDetail;
  if (detail === undefined) return undefined;
  const session = detail.sessions.find(
    (row) => row.id === issue.sessionId && row.role === "execution",
  );
  return hasAvailableSessionCarrier(detail, session, issue.carrierId)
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
  const checkedDetail = issue.checkedDetail;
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
            {session !== undefined && checkedDetail !== undefined && (
              <Button
                variant="primary"
                size="sm"
                type="button"
                disabled={busy || issue.checking}
                onClick={() => onOpen(checkedDetail, session)}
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
