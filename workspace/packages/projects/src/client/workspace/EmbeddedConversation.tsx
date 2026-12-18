import type { ReactNode } from "react";
import type { ConversationViewsProps } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {
  PropsRenderFactories,
  PropsRuntime,
} from "@deepseek-ai/dsh-client-ui-slots/client";

type EmbeddedConversationProps = PropsRuntime<"projects.main.conversation"> &
  PropsRenderFactories;

function FixedChatView({ renderSlot }: ConversationViewsProps): ReactNode {
  return <>{renderSlot("conversation.session", { view: "chat" })}</>;
}

const ignoreWorkspaceSelected = async (): Promise<void> => {};

/** One stable embedded factory occurrence using DSH's ordinary chat view. */
export function EmbeddedConversation({
  sessionId,
  useSession,
  useConversation,
  useSessions,
  renderFactorySlot,
}: EmbeddedConversationProps): ReactNode {
  const session = useSession((snapshot) => snapshot);
  const conversation = useConversation((snapshot) => snapshot);
  const active =
    conversation.activeTargets.size > 0 ||
    (!session.blank && !session.awaitingFirstTurn) ||
    session.running;
  const shellPhase = active
    ? "active"
    : session.promptAttempted
      ? "engaging"
      : "blank";
  const summaryBlank = useSessions((state) => state.byId[sessionId]?.blank);
  const settling =
    shellPhase === "blank" &&
    session.openState === "loading" &&
    summaryBlank !== true;
  const phase = settling
    ? "settling"
    : shellPhase === "blank"
      ? "hero"
      : "active";
  return renderFactorySlot(
    "conversation.content",
    {
      variant: "embedded",
      phase,
      hero: false,
      onWorkspaceSelected: ignoreWorkspaceSelected,
    },
    {
      slots: { views: FixedChatView },
    },
  );
}
