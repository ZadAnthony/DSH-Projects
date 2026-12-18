import {
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type {
  NativeProjectSource,
  NativeProjectSourceItem,
} from "../../../shared/source-types.ts";
import type {
  OverviewNavigation,
  OverviewSourceView,
} from "../../../features/overview/contract.ts";
import type { LibrarySelection } from "../../library/index.ts";
import type {
  LibraryReading,
  ReadingOrigin,
} from "../../workflow-reading.ts";
import type {
  ProjectPanelNavigation,
  ProjectsPanelActions,
} from "../../controller.ts";
import {
  unavailableSourceText,
  type ProjectSourcePanelState,
} from "../../sources/ProjectSourcesPanel.tsx";
import type { SideView } from "../useWorkspaceLayout.ts";
import type {
  ReadingCoreContext,
  ReadingLayoutControls,
  SelectExecutionFn,
  SourceRequestChannel,
  UnavailableSourceEntry,
} from "./types.ts";

export interface UseSourcesAndBoardReadingParams
  extends ReadingCoreContext,
    ReadingLayoutControls {
  readonly projectNavigation: ProjectPanelNavigation | undefined;
  readonly overviewOpen: boolean;
  readonly sideView: SideView;
  readonly visibleConversation: "main" | "execution";
  readonly sideOpeners: MutableRefObject<
    Partial<Record<SideView, HTMLElement>>
  >;
  readonly sideFocusRequest: MutableRefObject<
    { readonly view: SideView; readonly target?: HTMLElement } | undefined
  >;
  readonly sourceReadingReturn: LibraryReading | undefined;
  readonly setSourceReadingReturn: Dispatch<
    SetStateAction<LibraryReading | undefined>
  >;
  readonly handledHistoryNavigation: MutableRefObject<number | undefined>;
  readonly sourceChannel: SourceRequestChannel;
  readonly clearSiblingPanels: () => void;
  readonly openLibraryReading: (
    selection: LibrarySelection,
    origin?: ReadingOrigin,
    ownerSessionId?: string,
    opener?: HTMLElement,
  ) => Promise<void>;
  readonly readProjectSource: ProjectsPanelActions["readProjectSource"];
  readonly overviewSource: ProjectsPanelActions["overviewSource"];
  readonly locateProjectSource: ProjectsPanelActions["locateProjectSource"];
}

export function useSourcesAndBoardReading({
  screen,
  projectDetail,
  projectNavigation,
  viewEpoch,
  overviewOpen,
  setOverviewOpen,
  sideView,
  setSideView,
  visibleConversation,
  setVisibleConversation,
  setFeedbackFocus,
  sideOpeners,
  sideFocusRequest,
  sourceReadingReturn,
  setSourceReadingReturn,
  handledHistoryNavigation,
  sourceChannel,
  clearSiblingPanels,
  openLibraryReading,
  setError,
  setReadingHints,
  readProjectSource,
  overviewSource,
  locateProjectSource,
  t,
}: UseSourcesAndBoardReadingParams) {
  const [sourceReturnView, setSourceReturnView] =
    useState<SideView>("sessions");
  const [sourcePanel, setSourcePanel] = useState<ProjectSourcePanelState>();
  const [boardSource, setBoardSource] = useState<OverviewSourceView>();

  const openSources = async (
    sources: readonly NativeProjectSource[],
    returnView: SideView = visibleConversation === "execution" && !overviewOpen
      ? "chat"
      : sideView,
    opener?: HTMLElement,
  ): Promise<void> => {
    if (
      screen.kind !== "project" ||
      projectDetail?.project.id !== screen.projectId
    )
      return;
    if (sideView !== "sources") {
      const target =
        opener ??
        (document.activeElement instanceof HTMLElement
          ? document.activeElement
          : undefined);
      sideOpeners.current.sources = target;
      sideFocusRequest.current = { view: "sources" };
    }
    if (returnView !== "libraryFile") setSourceReadingReturn(undefined);
    const request = ++sourceChannel.request.current;
    setSourcePanel({
      sources,
      reads: [],
      loading: sources.length > 0,
      failed: false,
    });
    clearSiblingPanels();
    setBoardSource(undefined);
    sourceChannel.abort.current?.abort();
    const abort = new AbortController();
    sourceChannel.abort.current = abort;
    setOverviewOpen(true);
    setSourceReturnView(returnView);
    setSideView("sources");
    if (sources.length === 0) return;
    const reads = await Promise.allSettled(
      sources.map(async (source) => ({
        source,
        value: await readProjectSource(
          projectDetail.project.id,
          source,
          abort.signal,
        ),
      })),
    );
    if (sourceChannel.request.current !== request || abort.signal.aborted)
      return;
    setSourcePanel({
      sources,
      reads: reads
        .filter(
          (
            result,
          ): result is PromiseFulfilledResult<{
            readonly source: NativeProjectSource;
            readonly value: Awaited<ReturnType<typeof readProjectSource>>;
          }> => result.status === "fulfilled",
        )
        .map((result) => result.value),
      loading: false,
      failed: reads.some((result) => result.status === "rejected"),
    });
  };

  const locateSource = async (
    source: NativeProjectSource,
    read: { readonly items: readonly NativeProjectSourceItem[] },
  ): Promise<void> => {
    if (
      screen.kind !== "project" ||
      projectDetail?.project.id !== screen.projectId
    )
      return;
    const session = projectDetail.sessions.find(
      (item) =>
        item.hostSessionId === source.hostSessionId ||
        item.carriers?.some(
          (carrier) => carrier.hostSessionId === source.hostSessionId,
        ),
    );
    if (session !== undefined && sourceReadingReturn !== undefined)
      setReadingHints((previous) => ({
        ...previous,
        [session.id]: { reading: sourceReadingReturn, mode: "source" },
      }));
    try {
      await locateProjectSource(screen.projectId, source, read);
    } catch (error) {
      if (
        error !== null &&
        typeof error === "object" &&
        "name" in error &&
        error.name === "AbortError"
      )
        return;
      console.error("[dsh-projects] source navigation failed", error);
      setError(t("p5.panel.sourceOpenFailed"));
    }
  };

  const navigateOverview = async (
    target: OverviewNavigation,
    selectExecution: SelectExecutionFn,
  ): Promise<void> => {
    if (
      screen.kind !== "project" ||
      projectDetail?.project.id !== screen.projectId
    )
      return;
    const focusSession = (sessionId: string): void => {
      const session = projectDetail.sessions.find(
        (item) => item.id === sessionId,
      );
      if (session?.role === "execution") selectExecution(projectDetail, session);
      else if (session?.role === "main") {
        setVisibleConversation("main");
        setOverviewOpen(false);
        setFeedbackFocus(session.id);
      }
    };
    if (target.kind !== "source") {
      focusSession(target.sessionId);
      return;
    }
    const reference = target.reference;
    switch (reference.kind) {
      case "native":
        await openSources([reference.source]);
        return;
      case "library":
      case "memory": {
        const epoch = viewEpoch.current;
        const request = ++sourceChannel.request.current;
        sourceChannel.abort.current?.abort();
        const abort = new AbortController();
        sourceChannel.abort.current = abort;
        try {
          if (reference.kind === "library") {
            const session = projectDetail.sessions.find(
              (item) => item.role === "main",
            );
            if (session === undefined)
              throw new Error(t("project.library.sessionUnavailable"));
            await openLibraryReading(
              {
                location: reference.location,
                name:
                  reference.location.kind === "project-file"
                    ? reference.location.relativePath.split("/").at(-1) ||
                      reference.location.relativePath
                    : t("p5.panel.referencedFile"),
              },
              { kind: "board" },
              session.id,
            );
            if (
              epoch !== viewEpoch.current ||
              request !== sourceChannel.request.current
            )
              return;
          } else {
            const value = await overviewSource(
              projectDetail.project.id,
              reference,
            );
            if (
              epoch !== viewEpoch.current ||
              request !== sourceChannel.request.current
            )
              return;
            setBoardSource(value);
            setSideView("boardSource");
          }
          setOverviewOpen(true);
        } catch (error) {
          console.error("[dsh-projects] board source navigation failed", error);
          if (
            epoch === viewEpoch.current &&
            request === sourceChannel.request.current &&
            !abort.signal.aborted
          )
            setError(t("p5.panel.sourceOpenFailed"));
        }
        return;
      }
      case "session":
        focusSession(reference.id);
        return;
    }
  };

  const openNavigationSource = (): void => {
    if (projectNavigation === undefined) return;
    const source = projectNavigation.target.source;
    if (
      source === undefined ||
      screen.kind !== "project" ||
      screen.projectId !== projectNavigation.detail.project.id ||
      handledHistoryNavigation.current === projectNavigation.id
    )
      return;
    handledHistoryNavigation.current = projectNavigation.id;
    const epoch = viewEpoch.current;
    // Explicit Memory/board/tool sources keep their original reader and raw-source policy.
    const reading = openSources([source], "sessions");
    const request = sourceChannel.request.current;
    const abort = sourceChannel.abort.current;
    void reading.catch(() => {
      if (
        epoch === viewEpoch.current &&
        request === sourceChannel.request.current &&
        abort === sourceChannel.abort.current &&
        !abort?.signal.aborted
      )
        setError(t("project.history.error"));
    });
  };

  const scrubUnavailableSources = (
    unavailable: ReadonlyMap<string, UnavailableSourceEntry>,
  ): void => {
    setSourcePanel((current) =>
      current === undefined
        ? current
        : {
            ...current,
            loading: false,
            reads: current.reads.map((read) => {
              const retired = unavailable.get(read.source.hostSessionId);
              return retired === undefined
                ? read
                : {
                    source: read.source,
                    value: {
                      resolved: false,
                      hostSessionId: read.source.hostSessionId,
                      items: [],
                      reason: unavailableSourceText(retired.kind, t),
                    },
                  };
            }),
          },
    );
  };

  const resetSourcesAndBoard = (): void => {
    setSourceReadingReturn(undefined);
    setSourceReturnView("sessions");
    setSourcePanel(undefined);
    setBoardSource(undefined);
  };

  const clearSourcesAndBoard = (): void => {
    setSourcePanel(undefined);
    setBoardSource(undefined);
  };

  return {
    sourceReturnView,
    sourcePanel,
    boardSource,
    openSources,
    locateSource,
    navigateOverview,
    openNavigationSource,
    scrubUnavailableSources,
    resetSourcesAndBoard,
    clearSourcesAndBoard,
  };
}
