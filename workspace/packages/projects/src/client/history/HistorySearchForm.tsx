import { useId, type ReactNode, type RefObject } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import { Button, Input, Select, StateDot } from "../ui/index.ts";
import type { ProjectDetail, ProjectHistorySpeaker } from "../../public-types.ts";

type Translate = PropsLocale<"projects">["t"];

export type HistoryTimeError = "fromTime" | "toTime" | "range";

function speakerLabel(value: ProjectHistorySpeaker | "", t: Translate): string {
  switch (value) {
    case "":
      return t("project.history.allSpeakers");
    case "user":
      return t("project.history.speaker.user");
    case "assistant":
      return t("project.history.speaker.assistant");
    case "project-delivery":
      return t("project.history.speaker.project-delivery");
    case "system":
      return t("project.history.speaker.system");
    case "tool":
      return t("project.history.speaker.tool");
    case "unknown":
      return t("project.history.speaker.unknown");
  }
}

export interface HistorySearchFormProps {
  readonly detail: ProjectDetail;
  readonly keyword: string;
  readonly sessionId: string;
  readonly speaker: ProjectHistorySpeaker | "";
  readonly fromTime: string;
  readonly toTime: string;
  readonly loading: boolean;
  readonly timeError: HistoryTimeError | undefined;
  readonly fromInputRef: RefObject<HTMLInputElement | null>;
  readonly toInputRef: RefObject<HTMLInputElement | null>;
  readonly onKeywordChange: (value: string) => void;
  readonly onSessionIdChange: (value: string) => void;
  readonly onSpeakerChange: (value: ProjectHistorySpeaker | "") => void;
  readonly onFromTimeChange: (value: string) => void;
  readonly onToTimeChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onReset: () => void;
  readonly t: Translate;
}

export function HistorySearchForm({
  detail,
  keyword,
  sessionId,
  speaker,
  fromTime,
  toTime,
  loading,
  timeError,
  fromInputRef,
  toInputRef,
  onKeywordChange,
  onSessionIdChange,
  onSpeakerChange,
  onFromTimeChange,
  onToTimeChange,
  onSubmit,
  onReset,
  t,
}: HistorySearchFormProps): ReactNode {
  const timeErrorId = useId();

  return (
    <form
      className="dsh-projects__history-form dsp-form-section"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="dsh-projects__history-searchbar">
        <label className="dsp-field dsh-projects__history-keyword">
          {t("project.history.keyword")}
          <Input
            value={keyword}
            placeholder={t("project.history.keyword.placeholder")}
            onChange={(event) => onKeywordChange(event.target.value)}
          />
        </label>
        <Button variant="primary" size="sm" type="submit" disabled={loading}>
          {loading && <StateDot state="ongoing" />}
          {t("project.history.searchAction")}
        </Button>
      </div>
      <div className="dsh-projects__history-filters">
        <label className="dsp-field">
          {t("project.history.session")}
          <Select
            aria-label={t("project.history.session")}
            value={sessionId}
            onValueChange={onSessionIdChange}
          >
            <option value="">{t("project.history.allSessions")}</option>
            {detail.sessions
              .filter(
                (session) =>
                  session.role === "main" || session.role === "execution",
              )
              .map((session) => (
                <option key={session.id} value={session.id}>
                  {session.role === "main"
                    ? t("project.main.label")
                    : session.title}
                </option>
              ))}
          </Select>
        </label>
        <label className="dsp-field">
          {t("project.history.speaker")}
          <Select
            aria-label={t("project.history.speaker")}
            value={speaker}
            onValueChange={(value) =>
              onSpeakerChange(value as ProjectHistorySpeaker | "")
            }
          >
            <option value="">{speakerLabel("", t)}</option>
            {(["user", "assistant", "project-delivery"] as const).map(
              (value) => (
                <option key={value} value={value}>
                  {speakerLabel(value, t)}
                </option>
              ),
            )}
          </Select>
        </label>
      </div>
      <details
        className="dsh-projects__history-date-filters"
        open={timeError === undefined ? undefined : true}
      >
        <summary>{t("project.history.dateFilter")}</summary>
        <div className="dsh-projects__history-date-fields">
          <label className="dsp-field">
            {t("project.history.fromTime")}
            <Input
              ref={fromInputRef}
              type="datetime-local"
              step="1"
              value={fromTime}
              aria-invalid={
                timeError === "fromTime" || timeError === "range" || undefined
              }
              aria-describedby={
                timeError === "fromTime" || timeError === "range"
                  ? timeErrorId
                  : undefined
              }
              onChange={(event) => onFromTimeChange(event.target.value)}
            />
          </label>
          <label className="dsp-field">
            {t("project.history.toTime")}
            <Input
              ref={toInputRef}
              type="datetime-local"
              step="1"
              value={toTime}
              aria-invalid={
                timeError === "toTime" || timeError === "range" || undefined
              }
              aria-describedby={
                timeError === "toTime" || timeError === "range"
                  ? timeErrorId
                  : undefined
              }
              onChange={(event) => onToTimeChange(event.target.value)}
            />
            {timeError !== undefined && (
              <span
                id={timeErrorId}
                className="projects-ui__field-error"
                role="alert"
              >
                {t(
                  timeError === "range"
                    ? "project.history.invalidTimeRange"
                    : "project.history.invalidLocalTime",
                )}
              </span>
            )}
          </label>
        </div>
      </details>
      <div className="dsh-projects__history-form-actions">
        <Button variant="outline" size="sm" type="button" onClick={onReset}>
          {t("p3.history.reset")}
        </Button>
      </div>
    </form>
  );
}
