import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import type {
  ProjectDetail,
  ProjectHistorySearchItem,
  ProjectHistorySearchRequest,
  ProjectHistorySearchResult,
  ProjectHistorySpeaker,
} from "../../public-types.ts";
import type { NativeProjectSource } from "../../shared/source-types.ts";
import type { HistoryTimeError } from "./HistorySearchForm.tsx";
import { sourceInvalidation } from "../sources/ProjectSourcesPanel.tsx";

type Translate = PropsLocale<"projects">["t"];

// Keep cursor coordinates only; every navigation still reads a single bounded batch.
export interface HistoryBatchPosition {
  readonly cursor?: string;
  readonly previous: readonly (string | undefined)[];
  readonly number: number;
}

const firstBatch: HistoryBatchPosition = { previous: [], number: 1 };

export interface UseHistoryControllerParams {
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
  readonly active: boolean;
  readonly t: Translate;
}

export interface HistoryController {
  readonly sessionId: string;
  readonly keyword: string;
  readonly fromTime: string;
  readonly toTime: string;
  readonly speaker: ProjectHistorySpeaker | "";
  readonly result: ProjectHistorySearchResult | undefined;
  readonly batch: HistoryBatchPosition;
  readonly unavailableResult: ProjectHistorySearchResult | undefined;
  readonly readError:
    | {
        readonly item: ProjectHistorySearchItem;
        readonly opener: HTMLElement;
      }
    | undefined;
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly timeError: HistoryTimeError | undefined;
  readonly fromInput: RefObject<HTMLInputElement | null>;
  readonly toInput: RefObject<HTMLInputElement | null>;
  readonly canContinue: boolean;
  readonly readableItems: readonly ProjectHistorySearchItem[];
  readonly onKeywordChange: (value: string) => void;
  readonly onSessionIdChange: (value: string) => void;
  readonly onSpeakerChange: (value: ProjectHistorySpeaker | "") => void;
  readonly onFromTimeChange: (value: string) => void;
  readonly onToTimeChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onReset: () => void;
  readonly retrySearch: () => void;
  readonly retryRead: () => void;
  readonly open: (
    item: ProjectHistorySearchItem,
    opener: HTMLElement,
  ) => Promise<void>;
  readonly markVersionSourcesUnavailable: (
    value: ProjectHistorySearchResult,
  ) => void;
  readonly goPreviousBatch: () => void;
  readonly goNextBatch: () => void;
  readonly goFirstBatch: () => void;
}

/** History search, bounded cursor pagination, source invalidation, and reader-open state machine. */
export function useHistoryController({
  projectId,
  detail,
  queryHistory,
  readHistory,
  active,
  t,
}: UseHistoryControllerParams): HistoryController {
  const [sessionId, setSessionId] = useState("");
  const [keyword, setKeyword] = useState("");
  const [fromTime, setFromTime] = useState("");
  const [toTime, setToTime] = useState("");
  const [speaker, setSpeaker] = useState<ProjectHistorySpeaker | "">("");
  const [result, setResult] = useState<ProjectHistorySearchResult>();
  const [resultDisposition, setResultDisposition] = useState("");
  const [batch, setBatch] = useState<HistoryBatchPosition>(firstBatch);
  const attemptedBatch = useRef<HistoryBatchPosition>(firstBatch);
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
  const [timeError, setTimeError] = useState<HistoryTimeError>();
  const fromInput = useRef<HTMLInputElement>(null);
  const toInput = useRef<HTMLInputElement>(null);
  const epoch = useRef(0);
  const abortRef = useRef<AbortController | undefined>(undefined);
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

  const search = async (
    position: HistoryBatchPosition = firstBatch,
  ): Promise<void> => {
    const from = fromTime === "" ? undefined : new Date(fromTime).getTime();
    const to = toTime === "" ? undefined : new Date(toTime).getTime();
    const invalidTime: HistoryTimeError | undefined =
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

  const invalidHosts = useMemo(
    () =>
      new Set(
        unavailableResult?.unavailableSources?.map(
          (source) => source.hostSessionId,
        ) ?? [],
      ),
    [unavailableResult],
  );
  const canContinue = useMemo(
    () =>
      resultDisposition === disposition &&
      !result?.items.some(
        (item) =>
          sourceInvalidation(detail, item.session.hostSessionId) !== undefined ||
          invalidHosts.has(item.session.hostSessionId),
      ),
    [resultDisposition, disposition, result, detail, invalidHosts],
  );
  const readableItems = useMemo(
    () =>
      result?.items.filter(
        (item) =>
          item.chat !== undefined &&
          sourceInvalidation(detail, item.session.hostSessionId) === undefined &&
          !invalidHosts.has(item.session.hostSessionId),
      ) ?? [],
    [result, detail, invalidHosts],
  );

  const markVersionSourcesUnavailable = (
    value: ProjectHistorySearchResult,
  ): void => {
    const sources = value.unavailableSources ?? [];
    if (sources.length === 0) return;
    const hosts = new Set(sources.map((source) => source.hostSessionId));
    setResult((previous) =>
      previous === undefined
        ? previous
        : {
            ...previous,
            status: "partial",
            items: previous.items.filter(
              (rowItem) => !hosts.has(rowItem.session.hostSessionId),
            ),
            unavailableSources: [
              ...(previous.unavailableSources ?? []).filter(
                (source) => !hosts.has(source.hostSessionId),
              ),
              ...sources,
            ],
          },
    );
  };

  return {
    sessionId,
    keyword,
    fromTime,
    toTime,
    speaker,
    result,
    batch,
    unavailableResult,
    readError,
    loading,
    error,
    timeError,
    fromInput,
    toInput,
    canContinue,
    readableItems,
    onKeywordChange: (value) => {
      changed();
      setKeyword(value);
    },
    onSessionIdChange: (value) => {
      changed();
      setSessionId(value);
    },
    onSpeakerChange: (value) => {
      changed();
      setSpeaker(value);
    },
    onFromTimeChange: (value) => {
      changed();
      setFromTime(value);
    },
    onToTimeChange: (value) => {
      changed();
      setToTime(value);
    },
    onSubmit: () => {
      void search();
    },
    onReset: () => {
      changed();
      setSessionId("");
      setSpeaker("");
      setKeyword("");
      setFromTime("");
      setToTime("");
    },
    retrySearch: () => {
      void search(attemptedBatch.current);
    },
    retryRead: () => {
      if (readError !== undefined) {
        void open(readError.item, readError.opener);
      }
    },
    open,
    markVersionSourcesUnavailable,
    goPreviousBatch: () => {
      void search({
        cursor: batch.previous[batch.previous.length - 1],
        previous: batch.previous.slice(0, -1),
        number: batch.number - 1,
      });
    },
    goNextBatch: () => {
      if (result?.nextCursor === undefined) return;
      void search({
        cursor: result.nextCursor,
        previous: [...batch.previous, batch.cursor],
        number: batch.number + 1,
      });
    },
    goFirstBatch: () => {
      void search();
    },
  };
}
