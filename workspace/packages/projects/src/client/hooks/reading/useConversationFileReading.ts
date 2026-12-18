import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { ConversationReading } from "../../workflow-reading.ts";
import type { ProjectConversationFileRequest } from "../../workflow-navigation.ts";
import type { ProjectsPanelActions } from "../../controller.ts";
import type {
  FeedbackFocusTarget,
  Screen,
  SideView,
} from "../useWorkspaceLayout.ts";
import type { ReadingHintsMap, Translate } from "./types.ts";

export interface UseConversationFileReadingParams {
  readonly screen: Screen;
  readonly conversationFileRequest: ProjectConversationFileRequest | undefined;
  readonly setOverviewOpen: Dispatch<SetStateAction<boolean>>;
  readonly setSideView: Dispatch<SetStateAction<SideView>>;
  readonly setFeedbackFocus: Dispatch<
    SetStateAction<FeedbackFocusTarget | undefined>
  >;
  readonly setError: Dispatch<SetStateAction<string | undefined>>;
  readonly setReadingHints: Dispatch<SetStateAction<ReadingHintsMap>>;
  readonly dismissConversationFile: ProjectsPanelActions["dismissConversationFile"];
  readonly returnToFileConversation: ProjectsPanelActions["returnToFileConversation"];
  readonly t: Translate;
}

export function useConversationFileReading({
  screen,
  conversationFileRequest,
  setOverviewOpen,
  setSideView,
  setFeedbackFocus,
  setError,
  setReadingHints,
  dismissConversationFile,
  returnToFileConversation,
  t,
}: UseConversationFileReadingParams) {
  const [conversationReading, setConversationReading] =
    useState<ConversationReading>();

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

  const openConversationReading = (reading: ConversationReading): void => {
    if (!reading.request.signal.aborted) {
      setConversationReading(reading);
      setOverviewOpen(true);
      setSideView("conversationFile");
    } else setError(t("p5.panel.readingContextEnded"));
  };

  const resetConversationReading = (): void => {
    setConversationReading(undefined);
  };

  return {
    conversationReading,
    setConversationReading,
    returnConversationReading,
    openConversationReading,
    resetConversationReading,
  };
}
