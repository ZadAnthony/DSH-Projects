import type { ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { ProjectDetail } from "../../public-types.ts";
import type { NativeEventSource } from "../../shared/source-types.ts";
import {
  Button,
  ErrorState,
  IconChevronLeftOutlineRegular,
} from "../ui/index.ts";
import {
  sourceInvalidation,
  unavailableSourceText,
} from "../sources/ProjectSourcesPanel.tsx";

type Translate = PropsLocale<"projects">["t"];

export function HistoryAttachmentViewer({
  detail,
  attachmentSource,
  onBackToMessage,
  renderSourceConversation,
  t,
}: {
  readonly detail: ProjectDetail;
  readonly attachmentSource: NativeEventSource;
  readonly onBackToMessage: () => void;
  readonly renderSourceConversation?:
    | ((
        detail: ProjectDetail,
        source: NativeEventSource,
        options: { readonly readOnly: true },
      ) => ReactNode)
    | undefined;
  readonly t: Translate;
}): ReactNode {
  const invalidation = sourceInvalidation(
    detail,
    attachmentSource.hostSessionId,
  );
  return (
    <>
      <header className="dsh-projects__history-context-actions dsh-projects__history-reading-meta">
        <Button
          variant="ghost"
          size="sm"
          icon={<IconChevronLeftOutlineRegular size={14} />}
          onClick={onBackToMessage}
        >
          {t("project.history.backToMessage")}
        </Button>
      </header>
      {invalidation !== undefined ? (
        <ErrorState title={unavailableSourceText(invalidation.kind, t)} />
      ) : (
        <div className="dsh-projects__history-reading-content">
          {renderSourceConversation?.(detail, attachmentSource, {
            readOnly: true,
          })}
        </div>
      )}
    </>
  );
}
