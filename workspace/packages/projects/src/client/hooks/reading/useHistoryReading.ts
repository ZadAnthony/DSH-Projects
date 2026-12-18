import {
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { NativeProjectSource } from "../../../shared/source-types.ts";
import type { LibraryReading } from "../../workflow-reading.ts";
import type { ProjectsPanelActions } from "../../controller.ts";
import { unavailableSourceText } from "../../sources/ProjectSourcesPanel.tsx";
import type { HistoryReadPanelState } from "../../history/HistoryPanel.tsx";
import type { SideView } from "../useWorkspaceLayout.ts";
import type {
  SourceRequestChannel,
  Translate,
  UnavailableSourceEntry,
} from "./types.ts";

export interface UseHistoryReadingParams {
  readonly viewEpoch: MutableRefObject<number>;
  readonly sourceChannel: SourceRequestChannel;
  readonly setOverviewOpen: Dispatch<SetStateAction<boolean>>;
  readonly setSideView: Dispatch<SetStateAction<SideView>>;
  readonly sideOpeners: MutableRefObject<
    Partial<Record<SideView, HTMLElement>>
  >;
  readonly sideFocusRequest: MutableRefObject<
    { readonly view: SideView; readonly target?: HTMLElement } | undefined
  >;
  readonly setSourceReadingReturn: Dispatch<
    SetStateAction<LibraryReading | undefined>
  >;
  readonly readHistory: ProjectsPanelActions["readHistory"];
  readonly t: Translate;
}

export function useHistoryReading({
  viewEpoch,
  sourceChannel,
  setOverviewOpen,
  setSideView,
  sideOpeners,
  sideFocusRequest,
  setSourceReadingReturn,
  readHistory,
  t,
}: UseHistoryReadingParams) {
  const handledHistoryNavigation = useRef<number | undefined>(undefined);
  const [historyReadPanel, setHistoryReadPanel] =
    useState<HistoryReadPanelState>();

  const readHistoryContext = async (
    projectId: string,
    source: NativeProjectSource,
    opener?: HTMLElement,
    keyword?: string,
  ): Promise<void> => {
    const focusOpener =
      opener ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined);
    setSourceReadingReturn(undefined);
    const epoch = viewEpoch.current;
    const request = ++sourceChannel.request.current;
    sourceChannel.abort.current?.abort();
    const abort = new AbortController();
    sourceChannel.abort.current = abort;
    sideOpeners.current.historyRead = focusOpener;
    sideFocusRequest.current = { view: "historyRead" };
    setHistoryReadPanel({ source, loading: true, keyword });
    setOverviewOpen(true);
    setSideView("historyRead");
    try {
      const result = await readHistory(
        projectId,
        { source, before: 2, after: 2 },
        abort.signal,
      );
      if (
        epoch !== viewEpoch.current ||
        request !== sourceChannel.request.current ||
        abort.signal.aborted
      )
        return;
      setHistoryReadPanel({ source, result, keyword });
    } catch (error) {
      if (
        epoch !== viewEpoch.current ||
        request !== sourceChannel.request.current ||
        abort.signal.aborted
      )
        return;
      console.error("[dsh-projects] history context read failed", error);
      setHistoryReadPanel({ source, failed: true, keyword });
    }
  };

  const scrubUnavailableHistory = (
    unavailable: ReadonlyMap<string, UnavailableSourceEntry>,
  ): void => {
    setHistoryReadPanel((current) => {
      const retired =
        current === undefined
          ? undefined
          : unavailable.get(current.source.hostSessionId);
      return current === undefined || retired === undefined
        ? current
        : {
            source: current.source,
            result: {
              status: "unavailable",
              found: false,
              items: [],
              limitations: [],
              reason: unavailableSourceText(retired.kind, t),
            },
          };
    });
  };

  const clearHistoryReading = (): void => {
    setHistoryReadPanel(undefined);
  };

  return {
    handledHistoryNavigation,
    historyReadPanel,
    setHistoryReadPanel,
    readHistoryContext,
    scrubUnavailableHistory,
    clearHistoryReading,
  };
}
