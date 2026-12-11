import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import type {
  ProjectDetail,
  ProjectSessionRecord,
} from "../../public-types.ts";
import type {
  NativeProjectSource,
  NativeProjectSourceItem,
} from "../../shared/source-types.ts";
import type {
  OverviewNavigation,
  OverviewSourceView,
} from "../../features/overview/contract.ts";
import type { LibrarySelection } from "../library/index.ts";
import type {
  ConversationReading,
  LibraryReading,
  ReadingHint,
  ReadingOrigin,
  ReadingScrollPosition,
} from "../workflow-reading.ts";
import type { ProjectConversationFileRequest } from "../workflow-navigation.ts";
import type {
  ProjectPanelNavigation,
  ProjectsPanelActions,
} from "../controller.ts";
import {
  unavailableSourceText,
  type ProjectSourcePanelState,
} from "../sources/ProjectSourcesPanel.tsx";
import type { HistoryReadPanelState } from "../history/HistoryPanel.tsx";
import type {
  FeedbackFocusTarget,
  Screen,
  SideView,
} from "./useWorkspaceLayout.ts";

type Translate = PropsLocale<"projects">["t"];

export type SessionReadingHint =
  | ReadingHint
  | { readonly conversation: ConversationReading; readonly mode: "feedback" };

export function libraryPositionKey(
  projectId: string,
  sessionId: string,
  selection: LibrarySelection,
): string {
  const location = selection.location;
  return JSON.stringify([
    projectId,
    sessionId,
    location.kind,
    location.kind === "project-file" ? location.relativePath : location.entryId,
    location.kind === "reference" ? location.relativePath ?? "" : "",
  ]);
}

export function useProjectReadingState({
  screen,
  projectDetail,
  projectNavigation,
  conversationFileRequest,
  viewEpoch,
  overviewOpen,
  setOverviewOpen,
  sideView,
  setSideView,
  visibleConversation,
  setVisibleConversation,
  setFeedbackFocus,
  libraryOpener,
  libraryFocusSource,
  sideOpeners,
  sideFocusRequest,
  selectExecution,
  setError,
  libraryActions,
  readProjectSource,
  readHistory,
  overviewSource,
  locateProjectSource,
  dismissConversationFile,
  returnToFileConversation,
  t,
}: {
  readonly screen: Screen;
  readonly projectDetail: ProjectDetail | undefined;
  readonly projectNavigation: ProjectPanelNavigation | undefined;
  readonly conversationFileRequest: ProjectConversationFileRequest | undefined;
  readonly viewEpoch: MutableRefObject<number>;
  readonly overviewOpen: boolean;
  readonly setOverviewOpen: Dispatch<SetStateAction<boolean>>;
  readonly sideView: SideView;
  readonly setSideView: Dispatch<SetStateAction<SideView>>;
  readonly visibleConversation: "main" | "execution";
  readonly setVisibleConversation: Dispatch<
    SetStateAction<"main" | "execution">
  >;
  readonly setFeedbackFocus: Dispatch<
    SetStateAction<FeedbackFocusTarget | undefined>
  >;
  readonly libraryOpener: MutableRefObject<HTMLElement | undefined>;
  readonly libraryFocusSource: MutableRefObject<
    NativeProjectSource | undefined
  >;
  readonly sideOpeners: MutableRefObject<
    Partial<Record<SideView, HTMLElement>>
  >;
  readonly sideFocusRequest: MutableRefObject<
    { readonly view: SideView; readonly target?: HTMLElement } | undefined
  >;
  readonly selectExecution: (
    detail: ProjectDetail,
    session: ProjectSessionRecord,
    origin?: "central" | "overview",
  ) => void;
  readonly setError: Dispatch<SetStateAction<string | undefined>>;
  readonly libraryActions: ProjectsPanelActions["libraryActions"];
  readonly readProjectSource: ProjectsPanelActions["readProjectSource"];
  readonly readHistory: ProjectsPanelActions["readHistory"];
  readonly overviewSource: ProjectsPanelActions["overviewSource"];
  readonly locateProjectSource: ProjectsPanelActions["locateProjectSource"];
  readonly dismissConversationFile: ProjectsPanelActions["dismissConversationFile"];
  readonly returnToFileConversation: ProjectsPanelActions["returnToFileConversation"];
  readonly t: Translate;
}) {
  const [conversationReading, setConversationReading] =
    useState<ConversationReading>();
  const handledHistoryNavigation = useRef<number>();
  const [sourceReturnView, setSourceReturnView] =
    useState<SideView>("sessions");
  const [libraryReturnView, setLibraryReturnView] = useState<
    "chat" | "sessions"
  >("sessions");
  const [sourcePanel, setSourcePanel] = useState<ProjectSourcePanelState>();
  const [historyReadPanel, setHistoryReadPanel] =
    useState<HistoryReadPanelState>();
  const [libraryReading, setLibraryReading] = useState<LibraryReading>();
  const libraryPositions = useRef(new Map<string, ReadingScrollPosition>());
  const [readingHints, setReadingHints] = useState<
    Record<string, SessionReadingHint>
  >({});
  const [sourceReadingReturn, setSourceReadingReturn] =
    useState<LibraryReading>();
  const libraryOrigin = useRef<ReadingOrigin>({ kind: "library" });
  const libraryReadEpoch = useRef(0);
  const libraryReadAbort = useRef<AbortController>();
  const [libraryScopeSessionId, setLibraryScopeSessionId] = useState<string>();
  const [boardSource, setBoardSource] = useState<OverviewSourceView>();
  const sourceAbort = useRef<AbortController>();
  const sourceRequest = useRef(0);

  const unavailableDisposition =
    projectDetail?.unavailableSources
      .map((source) => `${source.hostSessionId}:${source.sourceRevision}`)
      .join("|") ?? "";

  useEffect(() => {
    if (
      projectDetail === undefined ||
      projectDetail.unavailableSources.length === 0
    )
      return;
    const unavailable = new Map(
      projectDetail.unavailableSources.map((source) => [
        source.hostSessionId,
        source,
      ]),
    );
    // Already rendered reads are scrubbed too; a late request cannot repopulate them.
    sourceRequest.current++;
    sourceAbort.current?.abort();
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
  }, [unavailableDisposition]);

  useEffect(() => {
    if (
      conversationFileRequest === undefined ||
      screen.kind !== "project" ||
      conversationFileRequest.projectId !== screen.projectId ||
      conversationFileRequest.signal.aborted
    )
      return;
    setConversationReading({
      request: conversationFileRequest,
      scrollTop: 0,
      offset: conversationFileRequest.line ?? 1,
    });
    setOverviewOpen(true);
    setSideView("conversationFile");
  }, [conversationFileRequest]);

  useEffect(
    () => () => {
      sourceRequest.current++;
      libraryReadEpoch.current++;
      sourceAbort.current?.abort();
      libraryReadAbort.current?.abort();
    },
    [],
  );

  const resetReadingState = (): void => {
    libraryReadEpoch.current++;
    libraryReadAbort.current?.abort();
    libraryPositions.current.clear();
    setConversationReading(undefined);
    setReadingHints({});
    setSourceReadingReturn(undefined);
    setLibraryScopeSessionId(undefined);
    libraryOrigin.current = { kind: "library" };
    setSourceReturnView("sessions");
    setLibraryReturnView("sessions");
    sourceRequest.current++;
    setSourcePanel(undefined);
    setHistoryReadPanel(undefined);
    setLibraryReading(undefined);
    setBoardSource(undefined);
    sourceAbort.current?.abort();
  };

  const clearReadingPanels = (): void => {
    sourceRequest.current++;
    setSourcePanel(undefined);
    setHistoryReadPanel(undefined);
    setLibraryReading(undefined);
    setBoardSource(undefined);
    sourceAbort.current?.abort();
  };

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
    const request = ++sourceRequest.current;
    setSourcePanel({
      sources,
      reads: [],
      loading: sources.length > 0,
      failed: false,
    });
    setHistoryReadPanel(undefined);
    setLibraryReading(undefined);
    setBoardSource(undefined);
    sourceAbort.current?.abort();
    const abort = new AbortController();
    sourceAbort.current = abort;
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
    if (sourceRequest.current !== request || abort.signal.aborted) return;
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

  const openLibraryReading = async (
    selection: LibrarySelection,
    origin: ReadingOrigin = libraryOrigin.current,
    ownerSessionId?: string,
    opener?: HTMLElement,
  ): Promise<void> => {
    if (
      screen.kind !== "project" ||
      projectDetail?.project.id !== screen.projectId
    )
      return;
    const session =
      projectDetail.sessions.find(
        (item) => item.id === (ownerSessionId ?? libraryScopeSessionId),
      ) ?? projectDetail.sessions.find((item) => item.role === "main");
    if (session === undefined) return;
    if (selection !== libraryReading?.selection) {
      libraryOpener.current =
        opener ??
        (document.activeElement instanceof HTMLElement
          ? document.activeElement
          : undefined);
      libraryFocusSource.current = undefined;
    }
    libraryOrigin.current = origin;
    setLibraryScopeSessionId(session.id);
    const epoch = ++libraryReadEpoch.current;
    libraryReadAbort.current?.abort();
    const abort = new AbortController();
    libraryReadAbort.current = abort;
    const position = libraryPositions.current.get(
      libraryPositionKey(screen.projectId, session.id, selection),
    ) ?? { scrollTop: 0, outerScrollTop: 0 };
    setLibraryReading({
      selection,
      sessionId: session.id,
      origin,
      loading: true,
      ...position,
    });
    setOverviewOpen(true);
    setSideView("libraryFile");
    try {
      const value = await libraryActions.open(
        {
          projectId: screen.projectId,
          sessionId: session.id,
          location: selection.location,
        },
        abort.signal,
      );
      if (epoch === libraryReadEpoch.current && !abort.signal.aborted)
        setLibraryReading({
          selection: { ...selection, name: value.name },
          sessionId: session.id,
          origin,
          value,
          ...position,
        });
    } catch (error) {
      if (epoch === libraryReadEpoch.current && !abort.signal.aborted)
        setLibraryReading({
          selection,
          sessionId: session.id,
          origin,
          error: error instanceof Error ? error.message : String(error),
          ...position,
        });
    }
  };

  const restoreLibraryReading = (reading: LibraryReading): void => {
    libraryReadEpoch.current++;
    libraryReadAbort.current?.abort();
    libraryOrigin.current = reading.origin;
    setLibraryScopeSessionId(reading.sessionId);
    setLibraryReading(reading);
    setOverviewOpen(true);
    setSideView("libraryFile");
  };

  const returnReadingToWork = (reading: LibraryReading): void => {
    if (
      screen.kind !== "project" ||
      projectDetail?.project.id !== screen.projectId
    )
      return;
    if (reading.origin.kind === "board") {
      setSideView("board");
      return;
    }
    if (reading.origin.kind !== "session") {
      setSideView("library");
      return;
    }
    const id = reading.origin.sessionId;
    const session = projectDetail.sessions.find((item) => item.id === id);
    if (session === undefined) {
      setError(t("p5.panel.originalSessionUnavailable"));
      return;
    }
    setReadingHints((previous) => ({
      ...previous,
      [id]: { reading, mode: "feedback" },
    }));
    if (session.role === "execution") selectExecution(projectDetail, session);
    else {
      setSideView("sessions");
      setOverviewOpen(false);
      setVisibleConversation("main");
    }
    setFeedbackFocus(id);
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

  const returnConversationReading = async (
    reading: ConversationReading,
    feedback: boolean,
  ): Promise<void> => {
    if (reading.request.signal.aborted) {
      setError(t("p5.panel.readingContextEnded"));
      return;
    }
    try {
      if (feedback)
        setReadingHints((previous) => ({
          ...previous,
          [reading.request.sessionId]: {
            conversation: reading,
            mode: "feedback",
          },
        }));
      await returnToFileConversation(reading.request);
      // 反馈后的续读仍消费这份活跃请求；真实文件 owner 的 close 会使它失效。
      if (!feedback) dismissConversationFile(reading.request.id);
      if (feedback) setFeedbackFocus(reading.request.sessionId);
    } catch (error) {
      console.error("[dsh-projects] return to conversation failed", error);
      setError(t("p5.panel.returnConversationFailed"));
    }
  };

  const openReadingHint = (hint: SessionReadingHint): void => {
    if ("reading" in hint) restoreLibraryReading(hint.reading);
    else if (!hint.conversation.request.signal.aborted) {
      setConversationReading(hint.conversation);
      setOverviewOpen(true);
      setSideView("conversationFile");
    } else setError(t("p5.panel.readingContextEnded"));
  };

  const hideReadingHint = (sessionId: string): void => {
    setReadingHints((previous) => {
      const next = { ...previous };
      delete next[sessionId];
      return next;
    });
  };

  const navigateOverview = async (
    target: OverviewNavigation,
  ): Promise<void> => {
    if (
      screen.kind !== "project" ||
      projectDetail?.project.id !== screen.projectId
    )
      return;
    if (target.kind === "source") {
      const reference = target.reference;
      switch (reference.kind) {
        case "native":
          await openSources([reference.source]);
          return;
        case "library":
        case "memory": {
          const epoch = viewEpoch.current;
          const request = ++sourceRequest.current;
          sourceAbort.current?.abort();
          const abort = new AbortController();
          sourceAbort.current = abort;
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
                request !== sourceRequest.current
              )
                return;
            } else {
              const value = await overviewSource(
                projectDetail.project.id,
                reference,
              );
              if (
                epoch !== viewEpoch.current ||
                request !== sourceRequest.current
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
              request === sourceRequest.current &&
              !abort.signal.aborted
            )
              setError(t("p5.panel.sourceOpenFailed"));
          }
          return;
        }
        case "session": {
          const session = projectDetail.sessions.find(
            (item) => item.id === reference.id,
          );
          if (session?.role === "execution")
            selectExecution(projectDetail, session);
          else if (session?.role === "main") {
            setVisibleConversation("main");
            setOverviewOpen(false);
            setFeedbackFocus(session.id);
          }
          return;
        }
      }
    }
    const session = projectDetail.sessions.find(
      (item) => item.id === target.sessionId,
    );
    if (session?.role === "execution") selectExecution(projectDetail, session);
    else if (session?.role === "main") {
      setVisibleConversation("main");
      setOverviewOpen(false);
      setFeedbackFocus(session.id);
    }
  };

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
    const request = ++sourceRequest.current;
    sourceAbort.current?.abort();
    const abort = new AbortController();
    sourceAbort.current = abort;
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
        request !== sourceRequest.current ||
        abort.signal.aborted
      )
        return;
      setHistoryReadPanel({ source, result, keyword });
    } catch (error) {
      if (
        epoch !== viewEpoch.current ||
        request !== sourceRequest.current ||
        abort.signal.aborted
      )
        return;
      console.error("[dsh-projects] history context read failed", error);
      setHistoryReadPanel({ source, failed: true, keyword });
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
    const request = sourceRequest.current;
    const abort = sourceAbort.current;
    void reading.catch(() => {
      if (
        epoch === viewEpoch.current &&
        request === sourceRequest.current &&
        abort === sourceAbort.current &&
        !abort?.signal.aborted
      )
        setError(t("project.history.error"));
    });
  };

  return {
    unavailableDisposition,
    handledHistoryNavigation,
    conversationReading,
    setConversationReading,
    sourceReturnView,
    libraryReturnView,
    setLibraryReturnView,
    sourcePanel,
    historyReadPanel,
    setHistoryReadPanel,
    libraryReading,
    setLibraryReading,
    libraryPositions,
    readingHints,
    sourceReadingReturn,
    setSourceReadingReturn,
    libraryOrigin,
    libraryScopeSessionId,
    setLibraryScopeSessionId,
    boardSource,
    sourceRequest,
    sourceAbort,
    openSources,
    openLibraryReading,
    restoreLibraryReading,
    returnReadingToWork,
    locateSource,
    returnConversationReading,
    openReadingHint,
    hideReadingHint,
    navigateOverview,
    readHistoryContext,
    openNavigationSource,
    resetReadingState,
    clearReadingPanels,
  };
}
