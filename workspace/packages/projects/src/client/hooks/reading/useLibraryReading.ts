import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { NativeProjectSource } from "../../../shared/source-types.ts";
import type { LibrarySelection } from "../../library/index.ts";
import type {
  LibraryReading,
  ReadingOrigin,
  ReadingScrollPosition,
} from "../../workflow-reading.ts";
import type { ProjectsPanelActions } from "../../controller.ts";
import type {
  ReadingCoreContext,
  ReadingLayoutControls,
  SelectExecutionFn,
} from "./types.ts";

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

export interface UseLibraryReadingParams
  extends ReadingCoreContext,
    ReadingLayoutControls {
  readonly libraryOpener: MutableRefObject<HTMLElement | undefined>;
  readonly libraryFocusSource: MutableRefObject<
    NativeProjectSource | undefined
  >;
  readonly libraryActions: ProjectsPanelActions["libraryActions"];
}

export function useLibraryReading({
  screen,
  projectDetail,
  viewEpoch,
  setOverviewOpen,
  setSideView,
  setVisibleConversation,
  setFeedbackFocus,
  libraryOpener,
  libraryFocusSource,
  setError,
  setReadingHints,
  libraryActions,
  t,
}: UseLibraryReadingParams) {
  const [libraryReturnView, setLibraryReturnView] = useState<
    "chat" | "sessions"
  >("sessions");
  const [libraryReading, setLibraryReading] = useState<LibraryReading>();
  const libraryPositions = useRef(new Map<string, ReadingScrollPosition>());
  const libraryOrigin = useRef<ReadingOrigin>({ kind: "library" });
  const libraryReadEpoch = useRef(0);
  const libraryReadAbort = useRef<AbortController | undefined>(undefined);
  const [libraryScopeSessionId, setLibraryScopeSessionId] = useState<string>();

  useEffect(
    () => () => {
      libraryReadEpoch.current++;
      libraryReadAbort.current?.abort();
    },
    [],
  );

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
    const startViewEpoch = viewEpoch.current;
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
      if (
        epoch === libraryReadEpoch.current &&
        viewEpoch.current === startViewEpoch &&
        !abort.signal.aborted
      )
        setLibraryReading({
          selection: { ...selection, name: value.name },
          sessionId: session.id,
          origin,
          value,
          ...position,
        });
    } catch (error) {
      if (
        epoch === libraryReadEpoch.current &&
        viewEpoch.current === startViewEpoch &&
        !abort.signal.aborted
      )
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

  const returnReadingToWork = (
    reading: LibraryReading,
    selectExecution: SelectExecutionFn,
  ): void => {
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

  const resetLibraryReading = (): void => {
    libraryReadEpoch.current++;
    libraryReadAbort.current?.abort();
    libraryPositions.current.clear();
    setLibraryScopeSessionId(undefined);
    libraryOrigin.current = { kind: "library" };
    setLibraryReturnView("sessions");
    setLibraryReading(undefined);
  };

  const clearLibraryReading = (): void => {
    libraryReadEpoch.current++;
    libraryReadAbort.current?.abort();
    setLibraryReading(undefined);
  };

  return {
    libraryReturnView,
    setLibraryReturnView,
    libraryReading,
    setLibraryReading,
    libraryPositions,
    libraryOrigin,
    libraryScopeSessionId,
    setLibraryScopeSessionId,
    openLibraryReading,
    restoreLibraryReading,
    returnReadingToWork,
    resetLibraryReading,
    clearLibraryReading,
  };
}
