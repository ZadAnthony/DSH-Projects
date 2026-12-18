import type { ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import {
  Button,
  EmptyState,
  ErrorState,
  IconChevronLeftOutlineRegular,
  IconSearchOutlineRegular,
  ListRow,
  LoadingState,
  Tag,
} from "../ui/index.ts";
import { formatIsoDateTime, formatUiDate } from "../ui/date-format.ts";
import type {
  ProjectDetail,
  ProjectHistoryReadResult,
  ProjectHistorySearchItem,
  ProjectHistorySearchRequest,
  ProjectHistorySearchResult,
} from "../../public-types.ts";
import type { NativeEventSource, NativeProjectSource } from "../../shared/source-types.ts";
import { HistoryTextMatch } from "./HistoryConversationReader.tsx";
import { HistoryMessageVersions, historySummaryText } from "./HistoryMessageVersions.tsx";
import { HistorySearchForm } from "./HistorySearchForm.tsx";
import { unavailableSourceText } from "../sources/ProjectSourcesPanel.tsx";
import { useHistoryController } from "./useHistoryController.ts";

type Translate = PropsLocale<"projects">["t"];

export interface HistoryReadPanelState {
  readonly source: NativeProjectSource;
  readonly result?: ProjectHistoryReadResult;
  readonly loading?: boolean;
  readonly failed?: boolean;
  readonly keyword?: string;
  readonly attachmentSource?: NativeEventSource;
  readonly attachmentOpener?: HTMLElement;
}

export interface HistoryPanelProps {
  readonly projectId: string;
  readonly detail: ProjectDetail;
  readonly queryHistory: (
    projectId: string,
    request: ProjectHistorySearchRequest,
    signal?: AbortSignal,
  ) => Promise<ProjectHistorySearchResult>;
  readonly readHistory: (
    projectId: string,
    source: NativeProjectSource,
    opener?: HTMLElement,
    keyword?: string,
  ) => Promise<void>;
  readonly t: Translate;
  readonly active?: boolean;
}

function historySpeakerText(item: ProjectHistorySearchItem, t: Translate): string {
  return t(
    item.chat?.kind === "communication"
      ? "project.history.speaker.project-delivery"
      : item.speaker === "user" || item.role === "user"
        ? "project.history.speaker.user"
        : "project.history.speaker.assistant",
  );
}

export function HistoryPanel({
  projectId,
  detail,
  queryHistory,
  readHistory,
  active = true,
  t,
}: HistoryPanelProps): ReactNode {
  const ctrl = useHistoryController({
    projectId,
    detail,
    queryHistory,
    readHistory,
    active,
    t,
  });

  return (
    <section
      className="dsh-projects__history"
      aria-label={t("project.history.title")}
    >
      <HistorySearchForm
        detail={detail}
        keyword={ctrl.keyword}
        sessionId={ctrl.sessionId}
        speaker={ctrl.speaker}
        fromTime={ctrl.fromTime}
        toTime={ctrl.toTime}
        loading={ctrl.loading}
        timeError={ctrl.timeError}
        fromInputRef={ctrl.fromInput}
        toInputRef={ctrl.toInput}
        onKeywordChange={ctrl.onKeywordChange}
        onSessionIdChange={ctrl.onSessionIdChange}
        onSpeakerChange={ctrl.onSpeakerChange}
        onFromTimeChange={ctrl.onFromTimeChange}
        onToTimeChange={ctrl.onToTimeChange}
        onSubmit={ctrl.onSubmit}
        onReset={ctrl.onReset}
        t={t}
      />
      {ctrl.loading && <LoadingState label={t("project.history.searching")} />}
      {ctrl.error !== undefined && (
        <>
          <ErrorState
            title={ctrl.error}
            retry={ctrl.retrySearch}
            retryLabel={t("list.retry")}
          />
          {ctrl.result !== undefined && (
            <p className="dsh-projects__history-meta" role="status">
              {t("project.history.retainedSnapshot", {
                page: String(ctrl.batch.number),
              })}
            </p>
          )}
        </>
      )}
      {ctrl.readError !== undefined && (
        <ErrorState
          title={t("p3.history.error")}
          retry={ctrl.retryRead}
          retryLabel={t("list.retry")}
        />
      )}
      {(ctrl.unavailableResult?.unavailableSources ?? []).map((source) => (
        <p
          key={`${source.hostSessionId}:${source.sourceRevision}`}
          className="dsh-projects__history-meta"
          role="status"
        >
          <Tag tone="warning">{unavailableSourceText(source.kind, t)}</Tag>
        </p>
      ))}
      {ctrl.unavailableResult?.limitations.map((limitation) => (
        <p key={limitation} className="dsh-projects__history-meta">
          {t("project.history.limitations", { value: limitation })}
        </p>
      ))}
      {ctrl.result !== undefined && (
        <>
          {ctrl.result.status === "partial" && (
            <p className="dsh-projects__history-meta" role="status">
              <Tag tone="warning">{t("project.history.partial")}</Tag>
            </p>
          )}
          {ctrl.result.status !== "unavailable" && ctrl.result.items.length === 0 && (
            <EmptyState
              icon={<IconSearchOutlineRegular size={32} />}
              title={t("project.history.empty")}
              description={t("p3.history.emptyHint")}
            />
          )}
          {(ctrl.result.unavailableSources ?? []).map((source) => (
            <p
              key={`${source.hostSessionId}:${source.sourceRevision}`}
              className="dsh-projects__history-meta"
              role="status"
            >
              <Tag tone="warning">{unavailableSourceText(source.kind, t)}</Tag>
            </p>
          ))}
          <div className="dsh-projects__history-results-heading">
            <span>
              {t(
                ctrl.keyword.trim() === ""
                  ? "project.history.recent"
                  : "project.history.results",
              )}
            </span>
            <span>{t("project.history.newestFirst")}</span>
          </div>
          <div className="dsh-projects__record-list">
            {ctrl.readableItems.map((item) => {
              const group = item.messageGroup;
              const content = (
                <>
                  <strong className="dsh-projects__history-result-title">
                    {item.session.title}
                  </strong>
                  <span className="dsh-projects__history-result-meta">
                    <span className="dsh-projects__history-result-speaker">
                      {historySpeakerText(item, t)}
                    </span>
                    <time dateTime={formatIsoDateTime(item.time)}>
                      {formatUiDate(item.time, t)}
                    </time>
                    {group !== undefined && !group.representativeIsLatest && (
                      <Tag>{t("project.history.earlierVersionMatch")}</Tag>
                    )}
                    {item.chat?.kind === "incomplete-reply" && (
                      <Tag tone="quiet">
                        {t("project.history.savedFragmentLabel")}
                      </Tag>
                    )}
                  </span>
                  <span
                    className={`dsh-projects__history-result-summary${item.nativeSource === undefined ? " dsh-projects__history-result-summary--unlinked" : ""}`}
                  >
                    <HistoryTextMatch
                      text={historySummaryText(item, t)}
                      keyword={ctrl.keyword}
                    />
                  </span>
                </>
              );
              const rowKey = `${item.session.id}:${item.seq}:${item.kind}`;
              const row =
                item.nativeSource === undefined ? (
                  <article
                    key={rowKey}
                    className="dsh-projects__history-result-row dsh-projects__history-result-row--unlinked"
                  >
                    {content}
                  </article>
                ) : (
                  <ListRow
                    key={rowKey}
                    className="dsh-projects__history-result-row"
                    aria-label={t("p3.history.openResult", {
                      session: item.session.title,
                      role: historySpeakerText(item, t),
                      time: formatUiDate(item.time, t),
                    })}
                    onClick={(event) => {
                      void ctrl.open(item, event.currentTarget);
                    }}
                    trailing={
                      <IconChevronLeftOutlineRegular
                        className="dsh-projects__entry-arrow"
                        size={14}
                      />
                    }
                  >
                    {content}
                  </ListRow>
                );
              return (
                <div
                  key={
                    group?.versionsCursor ??
                    `${item.session.hostSessionId}:${item.seq}:${item.kind}:${item.messageId ?? item.toolCallId ?? ""}`
                  }
                >
                  {row}
                  {group !== undefined && group.versionCount > 1 && (
                    <HistoryMessageVersions
                      projectId={projectId}
                      group={group}
                      queryHistory={queryHistory}
                      open={ctrl.open}
                      t={t}
                      onUnavailable={ctrl.markVersionSourcesUnavailable}
                    />
                  )}
                </div>
              );
            })}
          </div>
          {ctrl.result.limitations.map((limitation) => (
            <p key={limitation} className="dsh-projects__history-meta">
              {t("project.history.limitations", { value: limitation })}
            </p>
          ))}
          <div className="dsh-projects__history-form-actions">
            <p className="dsh-projects__history-meta" role="status">
              {t("project.history.batchNumber", {
                page: String(ctrl.batch.number),
              })}
            </p>
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={ctrl.loading || !ctrl.canContinue || ctrl.batch.previous.length === 0}
              onClick={ctrl.goPreviousBatch}
            >
              {t("project.history.previous")}
            </Button>
            {ctrl.result.nextCursor !== undefined && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={ctrl.loading || !ctrl.canContinue}
                onClick={ctrl.goNextBatch}
              >
                {t("project.history.nextBatch")}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={ctrl.loading || (ctrl.batch.number === 1 && ctrl.canContinue)}
              onClick={ctrl.goFirstBatch}
            >
              {t("project.history.firstBatch")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
