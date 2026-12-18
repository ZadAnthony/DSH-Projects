import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import {
  Button,
  ErrorState,
  IconChevronLeftOutlineRegular,
  ListRow,
  LoadingState,
  Tag,
} from "../ui/index.ts";
import { formatIsoDateTime, formatUiDate } from "../ui/date-format.ts";
import type {
  ProjectHistorySearchItem,
  ProjectHistorySearchRequest,
  ProjectHistorySearchResult,
} from "../../public-types.ts";

type Translate = PropsLocale<"projects">["t"];

export function historySummaryText(item: ProjectHistorySearchItem, t: Translate): string {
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

export interface HistoryMessageVersionsProps {
  readonly projectId: string;
  readonly group: NonNullable<ProjectHistorySearchItem["messageGroup"]>;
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
}

export function HistoryMessageVersions({
  projectId,
  group,
  queryHistory,
  open,
  t,
  onUnavailable,
}: HistoryMessageVersionsProps): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<ProjectHistorySearchResult>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const epoch = useRef(0);
  const abortRef = useRef<AbortController | undefined>(undefined);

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

  const nextCursor = result?.nextCursor;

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
                  <time dateTime={formatIsoDateTime(version.time)}>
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
          {nextCursor !== undefined && !loading && (
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() => {
                void load(nextCursor, true);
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
