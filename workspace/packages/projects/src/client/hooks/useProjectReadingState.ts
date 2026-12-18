import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { ProjectDetail } from "../../public-types.ts";
import type { LibraryReading } from "../workflow-reading.ts";
import type { ProjectConversationFileRequest } from "../workflow-navigation.ts";
import type {
  ProjectPanelNavigation,
  ProjectsPanelActions,
} from "../controller.ts";
import type { Screen, useWorkspaceLayout } from "./useWorkspaceLayout.ts";
import type {
  ReadingHintsMap,
  SessionReadingHint,
  SourceRequestChannel,
  Translate,
} from "./reading/types.ts";
import {
  libraryPositionKey,
  useLibraryReading,
} from "./reading/useLibraryReading.ts";
import { useConversationFileReading } from "./reading/useConversationFileReading.ts";
import { useHistoryReading } from "./reading/useHistoryReading.ts";
import { useSourcesAndBoardReading } from "./reading/useSourcesAndBoardReading.ts";

export { libraryPositionKey };
export type { SessionReadingHint };

export interface UseProjectReadingStateParams {
  readonly screen: Screen;
  readonly projectDetail: ProjectDetail | undefined;
  readonly projectNavigation: ProjectPanelNavigation | undefined;
  readonly conversationFileRequest: ProjectConversationFileRequest | undefined;
  readonly viewEpoch: MutableRefObject<number>;
  readonly layout: ReturnType<typeof useWorkspaceLayout>;
  readonly setError: Dispatch<SetStateAction<string | undefined>>;
  readonly libraryActions: ProjectsPanelActions["libraryActions"];
  readonly readProjectSource: ProjectsPanelActions["readProjectSource"];
  readonly readHistory: ProjectsPanelActions["readHistory"];
  readonly overviewSource: ProjectsPanelActions["overviewSource"];
  readonly locateProjectSource: ProjectsPanelActions["locateProjectSource"];
  readonly dismissConversationFile: ProjectsPanelActions["dismissConversationFile"];
  readonly returnToFileConversation: ProjectsPanelActions["returnToFileConversation"];
  readonly t: Translate;
}

/** Composes the four project-reading domains (library, conversation file, history, sources/board). */
export function useProjectReadingState({
  screen,
  projectDetail,
  projectNavigation,
  conversationFileRequest,
  viewEpoch,
  layout,
  setError,
  libraryActions,
  readProjectSource,
  readHistory,
  overviewSource,
  locateProjectSource,
  dismissConversationFile,
  returnToFileConversation,
  t,
}: UseProjectReadingStateParams) {
  const [readingHints, setReadingHints] = useState<ReadingHintsMap>({});
  const [sourceReadingReturn, setSourceReadingReturn] =
    useState<LibraryReading>();
  const sourceRequest = useRef(0);
  const sourceAbort = useRef<AbortController | undefined>(undefined);
  const sourceChannel: SourceRequestChannel = {
    request: sourceRequest,
    abort: sourceAbort,
  };

  const core = {
    screen,
    projectDetail,
    viewEpoch,
    setError,
    setReadingHints,
    t,
  };
  const layoutControls = {
    setOverviewOpen: layout.setOverviewOpen,
    setSideView: layout.setSideView,
    setVisibleConversation: layout.setVisibleConversation,
    setFeedbackFocus: layout.setFeedbackFocus,
  };

  const library = useLibraryReading({
    ...core,
    ...layoutControls,
    libraryOpener: layout.libraryOpener,
    libraryFocusSource: layout.libraryFocusSource,
    libraryActions,
  });

  const conversationFile = useConversationFileReading({
    screen,
    conversationFileRequest,
    setOverviewOpen: layout.setOverviewOpen,
    setSideView: layout.setSideView,
    setFeedbackFocus: layout.setFeedbackFocus,
    setError,
    setReadingHints,
    dismissConversationFile,
    returnToFileConversation,
    t,
  });

  const history = useHistoryReading({
    viewEpoch,
    sourceChannel,
    setOverviewOpen: layout.setOverviewOpen,
    setSideView: layout.setSideView,
    sideOpeners: layout.sideOpeners,
    sideFocusRequest: layout.sideFocusRequest,
    setSourceReadingReturn,
    readHistory,
    t,
  });

  const sourcesAndBoard = useSourcesAndBoardReading({
    ...core,
    ...layoutControls,
    projectNavigation,
    overviewOpen: layout.overviewOpen,
    sideView: layout.sideView,
    visibleConversation: layout.visibleConversation,
    sideOpeners: layout.sideOpeners,
    sideFocusRequest: layout.sideFocusRequest,
    sourceReadingReturn,
    setSourceReadingReturn,
    handledHistoryNavigation: history.handledHistoryNavigation,
    sourceChannel,
    clearSiblingPanels: () => {
      history.clearHistoryReading();
      library.clearLibraryReading();
    },
    openLibraryReading: library.openLibraryReading,
    readProjectSource,
    overviewSource,
    locateProjectSource,
  });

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
    sourcesAndBoard.scrubUnavailableSources(unavailable);
    history.scrubUnavailableHistory(unavailable);
  }, [unavailableDisposition]);

  useEffect(
    () => () => {
      sourceRequest.current++;
      sourceAbort.current?.abort();
    },
    [],
  );

  const openReadingHint = (hint: SessionReadingHint): void => {
    if ("reading" in hint) library.restoreLibraryReading(hint.reading);
    else conversationFile.openConversationReading(hint.conversation);
  };

  const hideReadingHint = (sessionId: string): void => {
    setReadingHints((previous) => {
      const next = { ...previous };
      delete next[sessionId];
      return next;
    });
  };

  const resetReadingState = (): void => {
    library.resetLibraryReading();
    conversationFile.resetConversationReading();
    setReadingHints({});
    sourcesAndBoard.resetSourcesAndBoard();
    sourceRequest.current++;
    history.clearHistoryReading();
    sourceAbort.current?.abort();
  };

  const clearReadingPanels = (): void => {
    sourceRequest.current++;
    sourcesAndBoard.clearSourcesAndBoard();
    history.clearHistoryReading();
    library.clearLibraryReading();
    sourceAbort.current?.abort();
  };

  return {
    unavailableDisposition,
    handledHistoryNavigation: history.handledHistoryNavigation,
    conversationReading: conversationFile.conversationReading,
    setConversationReading: conversationFile.setConversationReading,
    sourceReturnView: sourcesAndBoard.sourceReturnView,
    libraryReturnView: library.libraryReturnView,
    setLibraryReturnView: library.setLibraryReturnView,
    sourcePanel: sourcesAndBoard.sourcePanel,
    historyReadPanel: history.historyReadPanel,
    setHistoryReadPanel: history.setHistoryReadPanel,
    libraryReading: library.libraryReading,
    setLibraryReading: library.setLibraryReading,
    libraryPositions: library.libraryPositions,
    readingHints,
    sourceReadingReturn,
    setSourceReadingReturn,
    libraryOrigin: library.libraryOrigin,
    libraryScopeSessionId: library.libraryScopeSessionId,
    setLibraryScopeSessionId: library.setLibraryScopeSessionId,
    boardSource: sourcesAndBoard.boardSource,
    sourceRequest,
    sourceAbort,
    openSources: sourcesAndBoard.openSources,
    openLibraryReading: library.openLibraryReading,
    restoreLibraryReading: library.restoreLibraryReading,
    returnReadingToWork: library.returnReadingToWork,
    locateSource: sourcesAndBoard.locateSource,
    returnConversationReading: conversationFile.returnConversationReading,
    openReadingHint,
    hideReadingHint,
    navigateOverview: sourcesAndBoard.navigateOverview,
    readHistoryContext: history.readHistoryContext,
    openNavigationSource: sourcesAndBoard.openNavigationSource,
    resetReadingState,
    clearReadingPanels,
  };
}
