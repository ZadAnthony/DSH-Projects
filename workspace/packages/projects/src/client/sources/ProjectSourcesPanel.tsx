import { useMemo, type ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  MarkdownDelegateProvider,
  MarkdownText,
  Tag,
} from "../ui/index.ts";
import { formatUiDate } from "../ui/date-format.ts";
import type {
  ProjectDetail,
  ProjectNativeSourceRead,
  ProjectUnavailableSource,
} from "../../public-types.ts";
import type { NativeProjectSource } from "../../shared/source-types.ts";
import { historyRecordReadingProjection } from "../../shared/history-display-summary.ts";

type Translate = PropsLocale<"projects">["t"];

export interface ProjectSourcePanelState {
  readonly sources: readonly NativeProjectSource[];
  readonly reads: readonly {
    readonly source: NativeProjectSource;
    readonly value: ProjectNativeSourceRead;
  }[];
  readonly loading: boolean;
  readonly failed: boolean;
}

function sourceRoleText(
  item: ProjectNativeSourceRead["items"][number],
  t: Translate,
): string {
  switch (item.speaker) {
    case "project-delivery":
      return t("project.sources.role.delivery");
    case "user":
      return t("project.sources.role.input");
    case "assistant":
      return t("project.sources.role.assistant");
    case "tool":
      return t("project.sources.role.tool");
    case "unknown":
      return t("project.sources.role.system");
  }
  if (item.sourceKind === "project-delivery")
    return t("project.sources.role.delivery");
  switch (item.role) {
    case "user":
      return t("project.sources.role.input");
    case "assistant":
      return t("project.sources.role.assistant");
    case "tool":
      return t("project.sources.role.tool");
    case "system":
      return t("project.sources.role.system");
  }
}

function sourceSender(
  item: ProjectNativeSourceRead["items"][number],
  detail: ProjectDetail,
): string | undefined {
  const senderSessionId = item.source?.senderSessionId;
  if (senderSessionId === undefined) return undefined;
  return (
    detail.sessions.find((session) => session.id === senderSessionId)?.title ??
    senderSessionId
  );
}

function sourceKey(source: NativeProjectSource): string {
  if (source.kind === "native-event") return JSON.stringify(source);
  return source.kind === "message"
    ? `message:${source.hostSessionId}:${source.messageId}`
    : `tool:${source.hostSessionId}:${source.toolCallId}`;
}

export function unavailableSourceText(
  kind: ProjectUnavailableSource["kind"],
  t: Translate,
): string {
  return t(`project.sources.${kind}`);
}

export function sourceInvalidation(
  detail: ProjectDetail,
  hostSessionId: string,
): ProjectUnavailableSource | undefined {
  return detail.unavailableSources.find(
    (source) => source.hostSessionId === hostSessionId,
  );
}

function HistoryRecordText({
  item,
  t,
}: {
  readonly item: ProjectNativeSourceRead["items"][number];
  readonly t: Translate;
}): ReactNode {
  const projection = useMemo(
    () =>
      historyRecordReadingProjection(
        item.text,
        {
          sessionLink: t("project.history.sessionLink"),
          incompleteReference: t("project.history.incompleteReference"),
          image: t("project.history.imageAlternative"),
        },
        item.partial === true,
      ),
    [item.text, item.partial, t],
  );
  const labels = useMemo(
    () => ({
      code: {
        copyLabel: t("p3.library.markdownCopy"),
        copiedLabel: t("p3.library.markdownCopied"),
      },
      footnotes: t("p3.library.markdownFootnotes"),
    }),
    [t],
  );
  return (
    <div className="dsh-projects__source-text" data-project-history-reading="">
      {projection.textOnly ? (
        projection.text
      ) : (
        <MarkdownDelegateProvider>
          <MarkdownText text={projection.text} labels={labels} />
        </MarkdownDelegateProvider>
      )}
    </div>
  );
}

function SourceMetadata({
  item,
  detail,
  t,
  recorded = false,
}: {
  readonly item: ProjectNativeSourceRead["items"][number];
  readonly detail: ProjectDetail;
  readonly t: Translate;
  readonly recorded?: boolean;
}): ReactNode {
  const hostSessionId =
    item.nativeSource?.hostSessionId ?? item.bodySource?.hostSessionId;
  const session = detail.sessions.find(
    (value) =>
      value.hostSessionId === hostSessionId ||
      value.carriers?.some((carrier) => carrier.hostSessionId === hostSessionId),
  );
  const sender = sourceSender(item, detail);
  if (recorded)
    return (
      <header className="dsh-projects__history-record-meta">
        <strong>{session?.title ?? t("p3.history.originalConversation")}</strong>
        <div className="dsh-projects__history-record-byline">
          <span>{sourceRoleText(item, t)}</span>
          <time dateTime={new Date(item.time).toISOString()}>
            {formatUiDate(item.time, t)}
          </time>
          {sender !== undefined && (
            <span>{t("project.history.sender", { value: sender })}</span>
          )}
        </div>
      </header>
    );
  return (
    <div className="dsh-projects__source-meta">
      {session !== undefined && (
        <Tag tone="quiet">
          {session.role === "main" ? t("project.main.label") : session.title}
        </Tag>
      )}
      <Tag tone="quiet">{sourceRoleText(item, t)}</Tag>
      <span>
        {t(item.isTarget ? "project.sources.target" : "project.sources.context")}
      </span>
      <time dateTime={new Date(item.time).toISOString()}>
        {formatUiDate(item.time, t)}
      </time>
      {sender !== undefined && (
        <span>{t("project.history.sender", { value: sender })}</span>
      )}
    </div>
  );
}

function VisibleItems({
  items,
  detail,
  t,
  recorded = false,
}: {
  readonly items: readonly ProjectNativeSourceRead["items"][number][];
  readonly detail: ProjectDetail;
  readonly t: Translate;
  readonly recorded?: boolean;
}): ReactNode {
  return items.map((item) => {
    const bounded =
      item.bodyRange !== undefined &&
      (item.bodyRange.start > 0 || item.bodyRange.end < item.bodyRange.total);
    return (
      <article
        key={`${item.seq}:${item.isTarget}:${item.kind}`}
        className="dsh-projects__source-item"
      >
        <SourceMetadata
          item={item}
          detail={detail}
          t={t}
          recorded={recorded}
        />
        {item.partial &&
          (recorded ? (
            <p className="dsh-projects__history-record-notice" role="status">
              {t(
                item.recordPhase === "saved-prefix"
                  ? "project.history.savedReplyFragment"
                  : "project.history.partial",
              )}
            </p>
          ) : (
            <p className="dsh-projects__history-meta" role="status">
              <Tag tone="warning">{t("project.history.partial")}</Tag>
            </p>
          ))}
        {recorded ? (
          <HistoryRecordText item={item} t={t} />
        ) : (
          <div className="dsh-projects__source-text">{item.text}</div>
        )}
        {bounded && (
          <p className="dsh-projects__history-meta" role="status">
            {t("p3.history.bodyRange", {
              start: String(item.bodyRange!.start + 1),
              end: String(item.bodyRange!.end),
              total: String(item.bodyRange!.total),
            })}
          </p>
        )}
        {!recorded &&
          (item.limitations ?? []).map((limitation) => (
            <p key={limitation} className="dsh-projects__history-meta">
              {limitation}
            </p>
          ))}
      </article>
    );
  });
}

export function ProjectSourcesPanel({
  state,
  detail,
  t,
  onLocate,
  onRetry,
}: {
  readonly state: ProjectSourcePanelState;
  readonly detail: ProjectDetail;
  readonly t: Translate;
  readonly onLocate?: (
    source: NativeProjectSource,
    read: ProjectNativeSourceRead,
  ) => void;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <>
      {state.loading && (
        <LoadingState label={t("project.sources.loading")} />
      )}
      {state.failed && (
        <ErrorState
          title={t("p3.history.sources.error")}
          retry={onRetry}
          retryLabel={t("list.retry")}
        />
      )}
      <div className="dsh-projects__record-list">
        {state.reads.map(({ source, value }) => (
          <article key={sourceKey(source)} className="dsh-projects__record">
            {sourceInvalidation(detail, source.hostSessionId) !== undefined ? (
              <ErrorState
                inline
                title={unavailableSourceText(
                  sourceInvalidation(detail, source.hostSessionId)!.kind,
                  t,
                )}
              />
            ) : !value.resolved ? (
              <ErrorState
                inline
                title={value.reason ?? t("project.sources.unresolved")}
              />
            ) : value.items.length === 0 ? (
              <p className="dsh-projects__overview-value">
                {t("project.sources.emptyNative")}
              </p>
            ) : (
              <>
                {value.partial && (
                  <p className="dsh-projects__history-meta" role="status">
                    <Tag tone="warning">{t("project.history.partial")}</Tag>
                  </p>
                )}
                <VisibleItems items={value.items} detail={detail} t={t} />
              </>
            )}
            {(value.limitations ?? []).map((limitation) => (
              <p key={limitation} className="dsh-projects__history-meta">
                {limitation}
              </p>
            ))}
            {value.resolved &&
              value.items.some((item) => item.isTarget) &&
              onLocate !== undefined &&
              sourceInvalidation(detail, source.hostSessionId) ===
                undefined && (
                <div className="dsh-projects__source-location">
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    onClick={() => onLocate(source, value)}
                  >
                    {t("p3.history.openOriginal")}
                  </Button>
                </div>
              )}
          </article>
        ))}
      </div>
      {!state.loading && !state.failed && state.reads.length === 0 && (
        <EmptyState title={t("project.sources.empty")} />
      )}
    </>
  );
}
