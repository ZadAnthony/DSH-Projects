import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import {
  Button,
  EmptyState,
  ErrorState,
  IconChevronLeftOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  ListRow,
  LoadingState,
  Select,
  StateDot,
  Tag,
} from "../ui/index.ts";
import { formatUiDate } from "../ui/date-format.ts";
import type {
  ProjectDetail,
  ProjectHistoryReadResult,
  ProjectHistorySearchItem,
  ProjectHistorySearchRequest,
  ProjectHistorySearchResult,
  ProjectHistorySpeaker,
} from "../../public-types.ts";
import type { NativeEventSource, NativeProjectSource } from "../../shared/source-types.ts";
import { HistoryTextMatch } from "./HistoryConversationReader.tsx";
import { sourceInvalidation, unavailableSourceText } from "../sources/ProjectSourcesPanel.tsx";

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

function historySummaryText(item: ProjectHistorySearchItem, t: Translate): string {
  if (item.displaySummary === undefined) return item.chat?.text ?? "";
  const text = item.displaySummary
    .map((part) =>
      typeof part === "string"
        ? part
        : t(
            part.kind === "partial-preview"
              ? "project.history.partialPreview"
              : "project.history.sessionLink",
          ),
    )
    .join("");
  return Array.from(text).slice(0, 256).join("");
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

function HistoryMessageVersions({
  projectId,
  item,
  queryHistory,
  open,
  t,
  onUnavailable,
}: {
  readonly projectId: string;
  readonly item: ProjectHistorySearchItem;
  readonly queryHistory: (
    projectId: string,
    request: ProjectHistorySearchRequest,
    signal?: AbortSignal,
  ) => Promise<ProjectHistorySearchResult>;
  readonly open: (
    item: ProjectHistorySearchItem,
    opener: HTMLElement,
  ) => Promise<void>;
  readonly t: Translate;
  readonly onUnavailable: (result: ProjectHistorySearchResult) => void;
}): ReactNode {
  const group = item.messageGroup!;
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<ProjectHistorySearchResult>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const epoch = useRef(0);
  const abortRef = useRef<AbortController>();
  useEffect(
    () => () => {
      epoch.current++;
      abortRef.current?.abort();
    },
    [group.versionsCursor],
  );
  const load = async (cursor: string, append = false): Promise<void> => {
    const current = ++epoch.current;
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    setLoading(true);
    setFailed(false);
    try {
      const value = await queryHistory(projectId, { cursor }, abort.signal);
      if (current !== epoch.current) return;
      if (value.status === "unavailable") {
        setResult(undefined);
        setFailed(true);
        onUnavailable(value);
        return;
      }
      setResult((previous) =>
        append && previous !== undefined
          ? {
              ...value,
              items: [...previous.items, ...value.items],
              limitations: [
                ...new Set([...previous.limitations, ...value.limitations]),
              ],
            }
          : value,
      );
    } catch {
      if (current === epoch.current) setFailed(true);
    } finally {
      if (current === epoch.current) setLoading(false);
    }
  };
  return (
    <details
      className="dsh-projects__history-versions"
      open={expanded}
      onToggle={(event) => {
        const opening = event.currentTarget.open;
        if (opening === expanded) return;
        setExpanded(opening);
        if (opening && result === undefined) void load(group.versionsCursor);
        if (!opening) {
          epoch.current++;
          abortRef.current?.abort();
          setLoading(false);
        }
      }}
    >
      <summary>
        {t("project.history.showVersions", {
          count: String(group.versionCount),
        })}
      </summary>
      {expanded && (
        <section aria-label={t("project.history.versions")}>
          {loading && <LoadingState label={t("project.history.searching")} />}
          {failed && (
            <ErrorState
              title={t("p3.history.error")}
              retry={() => {
                void load(
                  result?.nextCursor ?? group.versionsCursor,
                  result !== undefined,
                );
              }}
              retryLabel={t("list.retry")}
            />
          )}
          {result?.items
            .filter((version) => version.chat !== undefined)
            .map((version) => (
              <ListRow
                key={`${version.seq}:${version.kind}:${version.messageId ?? ""}`}
                className="dsh-projects__history-result-row"
                disabled={version.nativeSource === undefined}
                aria-label={t("project.history.openVersion", {
                  phase: version.recordPhase ?? version.kind,
                  time: formatUiDate(version.time, t),
                })}
                trailing={
                  version.nativeSource === undefined ? undefined : (
                    <IconChevronLeftOutlineRegular
                      className="dsh-projects__entry-arrow"
                      size={14}
                      aria-hidden="true"
                    />
                  )
                }
                onClick={(event) => {
                  void open(version, event.currentTarget);
                }}
              >
                <span className="dsh-projects__history-result-meta">
                  <time dateTime={new Date(version.time).toISOString()}>
                    {formatUiDate(version.time, t)}
                  </time>
                  {version.matchesSearch && (
                    <Tag>{t("project.history.versionMatches")}</Tag>
                  )}
                  {version.chat?.kind === "incomplete-reply" && (
                    <Tag tone="quiet">
                      {t("project.history.savedFragmentLabel")}
                    </Tag>
                  )}
                </span>
                <span className="dsh-projects__history-result-summary">
                  {historySummaryText(version, t)}
                </span>
              </ListRow>
            ))}
          {result?.limitations.map((limitation) => (
            <p key={limitation}>
              {t("project.history.limitations", { value: limitation })}
            </p>
          ))}
          {result?.nextCursor !== undefined && !loading && (
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() => {
                void load(result.nextCursor!, true);
              }}
            >
              {t("project.history.nextVersions")}
            </Button>
          )}
        </section>
      )}
    </details>
  );
}

export function HistoryPanel({
  projectId,
  detail,
  queryHistory,
  readHistory,
  active = true,
  t,
}: {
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
}): ReactNode {
  const [sessionId, setSessionId] = useState("");
  const [keyword, setKeyword] = useState("");
  const [fromTime, setFromTime] = useState("");
  const [toTime, setToTime] = useState("");
  const [speaker, setSpeaker] = useState<ProjectHistorySpeaker | "">("");
  const [result, setResult] = useState<ProjectHistorySearchResult>();
  const [resultDisposition, setResultDisposition] = useState("");
  // Keep cursor coordinates only; every navigation still reads a single bounded batch.
  type BatchPosition = {
    readonly cursor?: string;
    readonly previous: readonly (string | undefined)[];
    readonly number: number;
  };
  const firstBatch: BatchPosition = { previous: [], number: 1 };
  const [batch, setBatch] = useState<BatchPosition>(firstBatch);
  const attemptedBatch = useRef<BatchPosition>(firstBatch);
  const [unavailableResult, setUnavailableResult] =
    useState<ProjectHistorySearchResult>();
  const [readError, setReadError] = useState<{
    readonly item: ProjectHistorySearchItem;
    readonly opener: HTMLElement;
  }>();
  const disposition = detail.unavailableSources
    .map((source) => `${source.hostSessionId}:${source.sourceRevision}`)
    .join("|");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [timeError, setTimeError] = useState<"fromTime" | "toTime" | "range">();
  const timeErrorId = useId();
  const fromInput = useRef<HTMLInputElement>(null);
  const toInput = useRef<HTMLInputElement>(null);
  const epoch = useRef(0);
  const abortRef = useRef<AbortController>();
  const readRecent = useRef(false);
  useEffect(
    () => () => {
      epoch.current++;
      abortRef.current?.abort();
    },
    [projectId],
  );
  const changed = (): void => {
    epoch.current++;
    abortRef.current?.abort();
    setResult(undefined);
    setResultDisposition("");
    setBatch(firstBatch);
    attemptedBatch.current = firstBatch;
    setUnavailableResult(undefined);
    setReadError(undefined);
    setLoading(false);
    setError(undefined);
    setTimeError(undefined);
  };
  useEffect(() => {
    changed();
  }, [projectId, disposition]);

  const search = async (position: BatchPosition = firstBatch): Promise<void> => {
    const from = fromTime === "" ? undefined : new Date(fromTime).getTime();
    const to = toTime === "" ? undefined : new Date(toTime).getTime();
    const invalidTime =
      from !== undefined && !Number.isFinite(from)
        ? "fromTime"
        : to !== undefined && !Number.isFinite(to)
          ? "toTime"
          : from !== undefined && to !== undefined && from >= to
            ? "range"
            : undefined;
    if (invalidTime !== undefined) {
      setTimeError(invalidTime);
      (invalidTime === "fromTime" ? fromInput : toInput).current?.focus();
      return;
    }
    setTimeError(undefined);
    const current = ++epoch.current;
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    setLoading(true);
    setError(undefined);
    setReadError(undefined);
    attemptedBatch.current = position;
    const request: ProjectHistorySearchRequest = {
      ...(sessionId === "" ? {} : { sessionIds: [sessionId] }),
      ...(keyword.trim() === "" ? {} : { keyword: keyword.trim() }),
      ...(speaker === "" ? {} : { speaker }),
      ...(from === undefined ? {} : { fromTime: from }),
      ...(to === undefined ? {} : { toTime: to }),
      ...(position.cursor === undefined ? {} : { cursor: position.cursor }),
    };
    try {
      const value = await queryHistory(projectId, request, abort.signal);
      if (current !== epoch.current) return;
      if (value.status === "unavailable") {
        // A failed continuation must not replace the last readable batch or advance its position.
        setUnavailableResult(value);
        setError(t("p3.history.error"));
      } else {
        setResult(value);
        setResultDisposition(disposition);
        setBatch(position);
        setUnavailableResult(undefined);
      }
    } catch {
      if (current === epoch.current) setError(t("p3.history.error"));
    } finally {
      if (current === epoch.current) setLoading(false);
    }
  };

  // Opening history is a bounded read of recent chat, never a model request.
  useEffect(() => {
    if (!active || readRecent.current) return;
    readRecent.current = true;
    void search();
  }, [projectId, active]);

  const open = async (
    item: ProjectHistorySearchItem,
    opener: HTMLElement,
  ): Promise<void> => {
    if (item.nativeSource === undefined) return;
    const current = epoch.current;
    setReadError(undefined);
    try {
      await readHistory(projectId, item.nativeSource, opener, keyword.trim());
    } catch {
      if (current === epoch.current) setReadError({ item, opener });
    }
  };
  const invalidHosts = new Set(
    unavailableResult?.unavailableSources?.map((source) => source.hostSessionId) ??
      [],
  );
  const canContinue =
    resultDisposition === disposition &&
    !result?.items.some(
      (item) =>
        sourceInvalidation(detail, item.session.hostSessionId) !== undefined ||
        invalidHosts.has(item.session.hostSessionId),
    );
  const readableItems =
    result?.items.filter(
      (item) =>
        item.chat !== undefined &&
        sourceInvalidation(detail, item.session.hostSessionId) === undefined &&
        !invalidHosts.has(item.session.hostSessionId),
    ) ?? [];

  return (
    <section
      className="dsh-projects__history"
      aria-label={t("project.history.title")}
    >
      <form
        className="dsh-projects__history-form dsp-form-section"
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <div className="dsh-projects__history-searchbar">
          <label className="dsp-field dsh-projects__history-keyword">
            {t("project.history.keyword")}
            <Input
              value={keyword}
              placeholder={t("project.history.keyword.placeholder")}
              onChange={(event) => {
                changed();
                setKeyword(event.target.value);
              }}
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
              onValueChange={(value) => {
                changed();
                setSessionId(value);
              }}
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
              onValueChange={(value) => {
                changed();
                setSpeaker(value as ProjectHistorySpeaker | "");
              }}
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
                ref={fromInput}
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
                onChange={(event) => {
                  changed();
                  setFromTime(event.target.value);
                }}
              />
            </label>
            <label className="dsp-field">
              {t("project.history.toTime")}
              <Input
                ref={toInput}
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
                onChange={(event) => {
                  changed();
                  setToTime(event.target.value);
                }}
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
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() => {
              changed();
              setSessionId("");
              setSpeaker("");
              setKeyword("");
              setFromTime("");
              setToTime("");
            }}
          >
            {t("p3.history.reset")}
          </Button>
        </div>
      </form>
      {loading && <LoadingState label={t("project.history.searching")} />}
      {error !== undefined && (
        <>
          <ErrorState
            title={error}
            retry={() => {
              void search(attemptedBatch.current);
            }}
            retryLabel={t("list.retry")}
          />
          {result !== undefined && (
            <p className="dsh-projects__history-meta" role="status">
              {t("project.history.retainedSnapshot", {
                page: String(batch.number),
              })}
            </p>
          )}
        </>
      )}
      {readError !== undefined && (
        <ErrorState
          title={t("p3.history.error")}
          retry={() => {
            void open(readError.item, readError.opener);
          }}
          retryLabel={t("list.retry")}
        />
      )}
      {(unavailableResult?.unavailableSources ?? []).map((source) => (
        <p
          key={`${source.hostSessionId}:${source.sourceRevision}`}
          className="dsh-projects__history-meta"
          role="status"
        >
          <Tag tone="warning">{unavailableSourceText(source.kind, t)}</Tag>
        </p>
      ))}
      {unavailableResult?.limitations.map((limitation) => (
        <p key={limitation} className="dsh-projects__history-meta">
          {t("project.history.limitations", { value: limitation })}
        </p>
      ))}
      {result !== undefined && (
        <>
          {result.status === "partial" && (
            <p className="dsh-projects__history-meta" role="status">
              <Tag tone="warning">{t("project.history.partial")}</Tag>
            </p>
          )}
          {result.status !== "unavailable" && result.items.length === 0 && (
            <EmptyState
              icon={<IconSearchOutlineRegular size={32} />}
              title={t("project.history.empty")}
              description={t("p3.history.emptyHint")}
            />
          )}
          {(result.unavailableSources ?? []).map((source) => (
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
                keyword.trim() === ""
                  ? "project.history.recent"
                  : "project.history.results",
              )}
            </span>
            <span>{t("project.history.newestFirst")}</span>
          </div>
          <div className="dsh-projects__record-list">
            {readableItems.map((item) => {
              const content = (
                <>
                  <strong className="dsh-projects__history-result-title">
                    {item.session.title}
                  </strong>
                  <span className="dsh-projects__history-result-meta">
                    <span className="dsh-projects__history-result-speaker">
                      {historySpeakerText(item, t)}
                    </span>
                    <time dateTime={new Date(item.time).toISOString()}>
                      {formatUiDate(item.time, t)}
                    </time>
                    {item.messageGroup !== undefined &&
                      !item.messageGroup.representativeIsLatest && (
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
                      keyword={keyword}
                    />
                  </span>
                </>
              );
              const row =
                item.nativeSource === undefined ? (
                  <article
                    key={`${item.session.id}:${item.seq}:${item.kind}`}
                    className="dsh-projects__history-result-row dsh-projects__history-result-row--unlinked"
                  >
                    {content}
                  </article>
                ) : (
                  <ListRow
                    key={`${item.session.id}:${item.seq}:${item.kind}`}
                    className="dsh-projects__history-result-row"
                    aria-label={t("p3.history.openResult", {
                      session: item.session.title,
                      role: historySpeakerText(item, t),
                      time: formatUiDate(item.time, t),
                    })}
                    onClick={(event) => {
                      void open(item, event.currentTarget);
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
                    item.messageGroup?.versionsCursor ??
                    `${item.session.hostSessionId}:${item.seq}:${item.kind}:${item.messageId ?? item.toolCallId ?? ""}`
                  }
                >
                  {row}
                  {item.messageGroup !== undefined &&
                    item.messageGroup.versionCount > 1 && (
                      <HistoryMessageVersions
                        projectId={projectId}
                        item={item}
                        queryHistory={queryHistory}
                        open={open}
                        t={t}
                        onUnavailable={(value) => {
                          const sources = value.unavailableSources ?? [];
                          if (sources.length === 0) return;
                          const hosts = new Set(
                            sources.map((source) => source.hostSessionId),
                          );
                          setResult((previous) =>
                            previous === undefined
                              ? previous
                              : {
                                  ...previous,
                                  status: "partial",
                                  items: previous.items.filter(
                                    (rowItem) =>
                                      !hosts.has(rowItem.session.hostSessionId),
                                  ),
                                  unavailableSources: [
                                    ...(previous.unavailableSources ?? []).filter(
                                      (source) => !hosts.has(source.hostSessionId),
                                    ),
                                    ...sources,
                                  ],
                                },
                          );
                        }}
                      />
                    )}
                </div>
              );
            })}
          </div>
          {result.limitations.map((limitation) => (
            <p key={limitation} className="dsh-projects__history-meta">
              {t("project.history.limitations", { value: limitation })}
            </p>
          ))}
          <div className="dsh-projects__history-form-actions">
            <p className="dsh-projects__history-meta" role="status">
              {t("project.history.batchNumber", {
                page: String(batch.number),
              })}
            </p>
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={loading || !canContinue || batch.previous.length === 0}
              onClick={() => {
                void search({
                  cursor: batch.previous[batch.previous.length - 1],
                  previous: batch.previous.slice(0, -1),
                  number: batch.number - 1,
                });
              }}
            >
              {t("project.history.previous")}
            </Button>
            {result.nextCursor !== undefined && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={loading || !canContinue}
                onClick={() => {
                  void search({
                    cursor: result.nextCursor,
                    previous: [...batch.previous, batch.cursor],
                    number: batch.number + 1,
                  });
                }}
              >
                {t("project.history.nextBatch")}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={loading || (batch.number === 1 && canContinue)}
              onClick={() => {
                void search();
              }}
            >
              {t("project.history.firstBatch")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
