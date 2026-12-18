import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import type { ProjectDetail, ProjectRecord } from "../../public-types.ts";
import type { NativeProjectSource } from "../../shared/source-types.ts";
import type {
  ProjectPanelNavigation,
  ProjectPanelReferences,
} from "../controller.ts";
import {
  OVERVIEW_DEFAULT_WIDTH,
  READING_DEFAULT_WIDTH,
  resolveOverviewLayout,
} from "../overview-layout.ts";

export type Screen =
  | { readonly kind: "loading" }
  | { readonly kind: "list" }
  | { readonly kind: "deletion"; readonly projectId: ProjectRecord["id"] }
  | {
      readonly kind: "project";
      readonly projectId: ProjectRecord["id"];
      readonly references: ProjectPanelReferences;
    };

export type SideView =
  | "sessions"
  | "chat"
  | "sources"
  | "library"
  | "board"
  | "schedule"
  | "history"
  | "historyRead"
  | "libraryFile"
  | "conversationFile"
  | "boardSource";

export type FeedbackFocusTarget =
  | string
  | { readonly sessionId: string; readonly target: "region" };

export interface RestoreFocusState {
  readonly target: "main" | "execution" | HTMLElement;
  readonly references: ProjectPanelReferences;
  readonly epoch: number;
  readonly projectId: string;
  readonly navigationId: number | undefined;
}

export interface ConversationCommitsState {
  readonly main: ProjectPanelReferences | undefined;
  readonly execution: ProjectPanelReferences | undefined;
}

const SELF_FOCUSING_SIDE_VIEWS: ReadonlySet<SideView> = new Set<SideView>([
  "libraryFile",
  "conversationFile",
  "sources",
  "history",
  "historyRead",
]);

const READING_SIDE_VIEWS: ReadonlySet<SideView> = new Set<SideView>([
  "libraryFile",
  "conversationFile",
  "historyRead",
  "sources",
  "boardSource",
]);

function isHiddenOrInert(element: HTMLElement): boolean {
  return element.closest("[hidden], [inert], [aria-hidden='true']") !== null;
}

function isFocusableTarget(target: HTMLElement | undefined): target is HTMLElement {
  return (
    target !== undefined &&
    target.isConnected &&
    target !== document.body &&
    target !== document.documentElement &&
    !target.matches(":disabled") &&
    !isHiddenOrInert(target)
  );
}

/** A pending focus may use the native port only after the real editable DOM is present and visible. */
function observeConversationInput(
  region: HTMLElement,
  current: () => boolean,
  focus: () => void,
): () => void {
  let active = true;
  let observer: MutationObserver | undefined;
  const attempt = (): void => {
    if (!active || !current() || !region.isConnected || isHiddenOrInert(region))
      return;
    const input = [
      ...region.querySelectorAll<HTMLElement>("[contenteditable='true']"),
    ].find((element) => element.isConnected && !isHiddenOrInert(element));
    if (input === undefined) return;
    active = false;
    observer?.disconnect();
    focus();
  };
  observer =
    typeof MutationObserver === "undefined"
      ? undefined
      : new MutationObserver(attempt);
  observer?.observe(region, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["contenteditable", "hidden", "inert", "aria-hidden"],
  });
  attempt();
  return () => {
    active = false;
    observer?.disconnect();
  };
}

/** Observe the actual workspace as host side panels resize it; never poll or remount seats. */
function useWorkspaceSize(
  element: HTMLElement | null,
): { readonly width: number; readonly viewportWidth: number } {
  const [size, setSize] = useState({
    width: 0,
    viewportWidth: typeof window === "undefined" ? 0 : window.innerWidth,
  });
  useLayoutEffect(() => {
    if (element === null) return;
    const update = (): void => {
      const width = element.getBoundingClientRect().width;
      const viewportWidth = window.innerWidth;
      setSize((previous) =>
        previous.width === width && previous.viewportWidth === viewportWidth
          ? previous
          : { width, viewportWidth },
      );
    };
    update();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(update);
    observer?.observe(element);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [element]);
  return size;
}

export function useWorkspaceLayout({
  screen,
  projectDetail,
  projectNavigation,
  viewEpoch,
  replyNavigation,
  focusConversationInput,
}: {
  readonly screen: Screen;
  readonly projectDetail: ProjectDetail | undefined;
  readonly projectNavigation: ProjectPanelNavigation | undefined;
  readonly viewEpoch: MutableRefObject<number>;
  readonly replyNavigation: MutableRefObject<AbortController | undefined>;
  readonly focusConversationInput?:
    | ((role: "main" | "execution") => void)
    | undefined;
}) {
  const sideTabsId = useId();
  const conversationTabsId = useId();

  const restoreFocus = useRef<RestoreFocusState | undefined>(undefined);
  const mainRegion = useRef<HTMLElement>(null);
  const executionRegion = useRef<HTMLElement>(null);
  const executionListRegion = useRef<HTMLElement>(null);
  const executionListFocus = useRef(false);
  const overviewTrigger = useRef<HTMLButtonElement>(null);
  const overviewClose = useRef<HTMLButtonElement>(null);
  const conversationTabTraversal = useRef(false);
  const sideRegion = useRef<HTMLDivElement>(null);
  const sideBack = useRef<HTMLButtonElement>(null);
  const libraryRegion = useRef<HTMLDivElement>(null);
  const libraryOpener = useRef<HTMLElement | undefined>(undefined);
  const libraryFocusSource = useRef<NativeProjectSource | undefined>(undefined);
  const sideOpeners = useRef<Partial<Record<SideView, HTMLElement>>>({});
  const sideFocusRequest = useRef<
    | {
        readonly view: SideView;
        readonly target?: HTMLElement;
      }
    | undefined
  >(undefined);

  const [conversationCommits, setConversationCommits] =
    useState<ConversationCommitsState>({
      main: undefined,
      execution: undefined,
    });
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [visibleConversation, setVisibleConversation] = useState<
    "main" | "execution"
  >("main");
  const [showExecutionList, setShowExecutionList] = useState(false);
  const [overviewPreferredWidth, setOverviewPreferredWidth] = useState(
    OVERVIEW_DEFAULT_WIDTH,
  );
  const [readingPreferredWidth, setReadingPreferredWidth] = useState(
    READING_DEFAULT_WIDTH,
  );
  const [workspaceElement, setWorkspaceElement] =
    useState<HTMLDivElement | null>(null);
  const workspaceSize = useWorkspaceSize(workspaceElement);
  const [sideView, setSideView] = useState<SideView>("sessions");
  const [feedbackFocus, setFeedbackFocus] = useState<FeedbackFocusTarget>();

  const focusView = useRef({
    screen,
    visibleConversation,
    showExecutionList,
    overviewOpen,
    epoch: viewEpoch.current,
    navigationId: projectNavigation?.id,
  });
  focusView.current = {
    screen,
    visibleConversation,
    showExecutionList,
    overviewOpen,
    epoch: viewEpoch.current,
    navigationId: projectNavigation?.id,
  };

  useEffect(() => {
    if (overviewOpen && !SELF_FOCUSING_SIDE_VIEWS.has(sideView))
      overviewClose.current?.focus({ preventScroll: true });
  }, [overviewOpen, screen.kind]);

  useLayoutEffect(() => {
    if (
      screen.kind !== "project" ||
      visibleConversation !== "execution" ||
      !showExecutionList ||
      !executionListFocus.current
    )
      return;
    executionListFocus.current = false;
    executionListRegion.current?.focus({ preventScroll: true });
  }, [screen.kind, visibleConversation, showExecutionList]);

  useLayoutEffect(() => {
    const request = sideFocusRequest.current;
    if (!overviewOpen || screen.kind !== "project") {
      sideFocusRequest.current = undefined;
      return;
    }
    if (request === undefined || request.view !== sideView) return;
    sideFocusRequest.current = undefined;
    const target = request.target;
    const fallback =
      sideView === "library"
        ? libraryRegion.current
        : sideBack.current ?? sideRegion.current;
    (isFocusableTarget(target) ? target : fallback)?.focus({
      preventScroll: true,
    });
  }, [overviewOpen, screen.kind, sideView]);

  useEffect(() => {
    if (screen.kind !== "project") {
      if (screen.kind !== "loading") restoreFocus.current = undefined;
      return;
    }
    const references = screen.references;
    const epoch = viewEpoch.current;
    const navigationId = projectNavigation?.id;
    const currentView = (): boolean => {
      const view = focusView.current;
      return (
        view.screen.kind === "project" &&
        view.screen.references === references &&
        viewEpoch.current === epoch &&
        view.epoch === epoch &&
        view.navigationId === navigationId
      );
    };
    const restoration = restoreFocus.current;
    const validRestoration =
      restoration !== undefined &&
      references !== restoration.references &&
      restoration.epoch === epoch &&
      restoration.projectId === screen.projectId &&
      restoration.navigationId === navigationId;
    if (
      restoration !== undefined &&
      !validRestoration &&
      references !== restoration.references
    )
      restoreFocus.current = undefined;
    if (feedbackFocus === undefined && !validRestoration) return;
    // Restoring an external control must follow both native children, whose mount focus may otherwise win.
    if (
      feedbackFocus === undefined &&
      validRestoration &&
      typeof restoration.target !== "string"
    ) {
      if (
        conversationCommits.main !== references ||
        (references.execution !== undefined &&
          conversationCommits.execution !== references)
      )
        return;
      if (
        currentView() &&
        restoration.target.isConnected &&
        restoration.target.closest("[hidden], [inert]") === null
      ) {
        restoration.target.focus({ preventScroll: true });
        if (restoreFocus.current === restoration)
          restoreFocus.current = undefined;
      }
      return;
    }
    const feedbackSessionId =
      typeof feedbackFocus === "string"
        ? feedbackFocus
        : feedbackFocus?.sessionId;
    const session =
      feedbackSessionId === undefined
        ? undefined
        : projectDetail?.project.id === screen.projectId
          ? projectDetail.sessions.find((item) => item.id === feedbackSessionId)
          : undefined;
    const role =
      feedbackFocus === undefined &&
      validRestoration &&
      typeof restoration.target === "string"
        ? restoration.target
        : session?.role;
    if (
      role === undefined ||
      role !== visibleConversation ||
      (role === "execution" && showExecutionList)
    )
      return;
    if (typeof feedbackFocus === "object" && feedbackFocus.target === "region") {
      if (
        !currentView() ||
        conversationCommits[role] !== references ||
        (role === "execution" &&
          references.executionSessionId !== feedbackSessionId)
      )
        return;
      const region =
        role === "main" ? mainRegion.current : executionRegion.current;
      if (region === null) return;
      region.focus({ preventScroll: true });
      setFeedbackFocus((current) =>
        current === feedbackFocus ? undefined : current,
      );
      return;
    }
    if (overviewOpen) return;
    const reference = role === "main" ? references.main : references.execution;
    if (reference === undefined || reference.readOnly) {
      if (reference?.readOnly && feedbackFocus !== undefined && currentView()) {
        (role === "main"
          ? mainRegion.current
          : executionRegion.current
        )?.focus({ preventScroll: true });
      }
      if (feedbackFocus !== undefined) setFeedbackFocus(undefined);
      else if (restoreFocus.current === restoration)
        restoreFocus.current = undefined;
      return;
    }
    if (
      (role === "execution" &&
        feedbackFocus !== undefined &&
        references.executionSessionId !== feedbackFocus) ||
      conversationCommits[role] !== references
    )
      return;
    const region =
      role === "main" ? mainRegion.current : executionRegion.current;
    if (region === null) return;
    return observeConversationInput(
      region,
      () =>
        currentView() &&
        !focusView.current.overviewOpen &&
        focusView.current.visibleConversation === role &&
        !(role === "execution" && focusView.current.showExecutionList),
      () => {
        focusConversationInput?.(role);
        if (feedbackFocus !== undefined) {
          setFeedbackFocus((current) =>
            current === feedbackFocus ? undefined : current,
          );
          // An explicit destination supersedes the preceding carrier's restoration request.
          restoreFocus.current = undefined;
        } else if (restoreFocus.current === restoration)
          restoreFocus.current = undefined;
      },
    );
  }, [
    feedbackFocus,
    screen,
    projectDetail,
    projectNavigation?.id,
    visibleConversation,
    showExecutionList,
    overviewOpen,
    conversationCommits,
    focusConversationInput,
  ]);

  const overviewReading = READING_SIDE_VIEWS.has(sideView);
  const overviewLayout = resolveOverviewLayout(
    workspaceSize.width,
    overviewReading ? readingPreferredWidth : overviewPreferredWidth,
    overviewReading,
  );
  const conversationWidth = overviewOpen
    ? overviewLayout.conversationWidth
    : workspaceSize.width;

  const closeOverview = useCallback((): void => {
    setOverviewOpen(false);
    overviewTrigger.current?.focus({ preventScroll: true });
  }, []);

  const showAllExecutions = useCallback((): void => {
    replyNavigation.current?.abort();
    setFeedbackFocus(undefined);
    restoreFocus.current = undefined;
    executionListFocus.current = true;
    setShowExecutionList(true);
    setVisibleConversation("execution");
    setOverviewOpen(false);
  }, [replyNavigation]);

  const resetLayoutSide = useCallback((): void => {
    setSideView("sessions");
    setVisibleConversation("main");
    setShowExecutionList(false);
    executionListFocus.current = false;
    setFeedbackFocus(undefined);
  }, []);

  return {
    sideTabsId,
    conversationTabsId,
    restoreFocus,
    mainRegion,
    executionRegion,
    executionListRegion,
    executionListFocus,
    overviewTrigger,
    overviewClose,
    conversationTabTraversal,
    sideRegion,
    sideBack,
    libraryRegion,
    libraryOpener,
    libraryFocusSource,
    sideOpeners,
    sideFocusRequest,
    focusView,
    conversationCommits,
    setConversationCommits,
    overviewOpen,
    setOverviewOpen,
    visibleConversation,
    setVisibleConversation,
    showExecutionList,
    setShowExecutionList,
    overviewPreferredWidth,
    setOverviewPreferredWidth,
    readingPreferredWidth,
    setReadingPreferredWidth,
    setWorkspaceElement,
    workspaceSize,
    sideView,
    setSideView,
    feedbackFocus,
    setFeedbackFocus,
    overviewReading,
    overviewLayout,
    conversationWidth,
    closeOverview,
    showAllExecutions,
    resetLayoutSide,
  };
}
