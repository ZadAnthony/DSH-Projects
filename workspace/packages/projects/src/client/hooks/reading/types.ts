import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import type {
  ProjectDetail,
  ProjectSessionRecord,
} from "../../../public-types.ts";
import type {
  ConversationReading,
  ReadingHint,
} from "../../workflow-reading.ts";
import type {
  FeedbackFocusTarget,
  Screen,
  SideView,
} from "../useWorkspaceLayout.ts";

export type Translate = PropsLocale<"projects">["t"];

export type SessionReadingHint =
  | ReadingHint
  | { readonly conversation: ConversationReading; readonly mode: "feedback" };

export type ReadingHintsMap = Record<string, SessionReadingHint>;

export type SelectExecutionFn = (
  detail: ProjectDetail,
  session: ProjectSessionRecord,
  origin?: "central" | "overview",
) => void;

export type UnavailableSourceEntry =
  ProjectDetail["unavailableSources"][number];

/** Shared cancellation channel coordinating source, history, and board-source reads. */
export interface SourceRequestChannel {
  readonly request: MutableRefObject<number>;
  readonly abort: MutableRefObject<AbortController | undefined>;
}

/** Shared layout/navigation setters passed from the workspace layout hook into reading domains. */
export interface ReadingLayoutControls {
  readonly setOverviewOpen: Dispatch<SetStateAction<boolean>>;
  readonly setSideView: Dispatch<SetStateAction<SideView>>;
  readonly setVisibleConversation: Dispatch<
    SetStateAction<"main" | "execution">
  >;
  readonly setFeedbackFocus: Dispatch<
    SetStateAction<FeedbackFocusTarget | undefined>
  >;
}

export interface ReadingCoreContext {
  readonly screen: Screen;
  readonly projectDetail: ProjectDetail | undefined;
  readonly viewEpoch: MutableRefObject<number>;
  readonly setError: Dispatch<SetStateAction<string | undefined>>;
  readonly setReadingHints: Dispatch<SetStateAction<ReadingHintsMap>>;
  readonly t: Translate;
}
