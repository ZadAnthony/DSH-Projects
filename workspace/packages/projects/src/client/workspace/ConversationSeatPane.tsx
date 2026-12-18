import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  PropsLocale,
  PropsRenderSlots,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import {
  Button,
  ErrorBoundary,
  ErrorState,
  LoadingState,
  Tag,
} from "../ui/index.ts";
import type {
  ProjectPanelReference,
  ProjectPanelReferences,
} from "../controller.ts";
import type { SessionReadingHint } from "../hooks/useProjectReadingState.ts";

type Translate = PropsLocale<"projects">["t"];

export interface ConversationFocusTarget {
  readonly id: number;
  readonly eventSeq: number;
  readonly messageId?: string | undefined;
}

export type RenderConversationFn = (
  reference: ProjectPanelReference,
  options: {
    readonly readOnly: boolean;
    readonly projectName?: string;
    readonly visible?: boolean;
    readonly focus?: ConversationFocusTarget | undefined;
  },
) => ReactNode;

/** A legal native input is shown only after its logical owner accepted the physical binding. */
function ProjectConversationReady({
  ready,
  commitKey,
  onContentCommit,
  children,
  t,
}: {
  readonly ready?: Promise<void> | undefined;
  readonly commitKey: ProjectPanelReferences;
  readonly onContentCommit: (committed: boolean) => void;
  readonly children: ReactNode;
  readonly t: Translate;
}): ReactNode {
  const contentCommit = useRef(onContentCommit);
  contentCommit.current = onContentCommit;
  const [settled, setSettled] = useState<{
    readonly ready: Promise<void>;
    readonly error?: string;
  }>();
  useEffect(() => {
    if (ready === undefined) return;
    let active = true;
    void ready.then(
      () => {
        if (active) setSettled({ ready });
      },
      (error) => {
        if (active)
          setSettled({
            ready,
            error: error instanceof Error ? error.message : String(error),
          });
      },
    );
    return () => {
      active = false;
    };
  }, [ready]);
  const contentReady =
    ready === undefined ||
    (settled?.ready === ready && settled.error === undefined);
  useEffect(() => {
    // A binding promise can settle before this component has rendered its children.
    // Child passive mount effects run first; only then may a parent consume input focus.
    if (!contentReady) return;
    const commit = contentCommit.current;
    commit(true);
    // A later mount can reuse cached references; its old DOM commit must not count.
    return () => {
      commit(false);
    };
  }, [commitKey, ready, contentReady]);
  if (ready !== undefined && settled?.ready !== ready)
    return (
      <LoadingState label={t("p5.panel.connectingConversation")} rows={1} />
    );
  if (
    ready !== undefined &&
    settled?.ready === ready &&
    settled.error !== undefined
  )
    return (
      <ErrorState
        title={t("p5.panel.conversationConnectionUnavailable")}
        description={t("p5.panel.conversationConnectionRecovery")}
        diagnostic={{
          label: t("p5.panel.errorDetails"),
          content: settled.error,
        }}
      />
    );
  return children;
}

function ReadingHintBanner({
  hint,
  t,
  onOpen,
  onHide,
}: {
  readonly hint: SessionReadingHint | undefined;
  readonly t: Translate;
  readonly onOpen: (hint: SessionReadingHint) => void;
  readonly onHide: () => void;
}): ReactNode {
  if (hint === undefined) return null;
  const title =
    "reading" in hint
      ? hint.reading.selection.name
      : hint.conversation.request.path
          .replaceAll("\\", "/")
          .split("/")
          .at(-1) || hint.conversation.request.path;
  return (
    <div className="dsh-projects__reading-context">
      <span>
        {hint.mode === "source"
          ? t("p5.panel.checkingSource")
          : t("p5.panel.aboutReadFile")}
      </span>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        onClick={() => onOpen(hint)}
      >
        {title}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        aria-label={t("p5.panel.hideReadingHint")}
        onClick={onHide}
      >
        {t("p5.common.hide")}
      </Button>
    </div>
  );
}

export interface ConversationSeatPaneProps {
  readonly seatRole: "main" | "execution";
  readonly regionRef: RefObject<HTMLElement | null>;
  readonly hidden: boolean;
  readonly panelId: string;
  readonly tabId: string;
  readonly splitConversations: boolean;
  readonly ariaLabel: string;
  readonly headingLabel: string;
  readonly onFocusCapture: () => void;
  readonly notices?: ReactNode;
  readonly readingHintSessionId: string | undefined;
  readonly readingHints: Record<string, SessionReadingHint>;
  readonly onOpenReadingHint: (hint: SessionReadingHint) => void;
  readonly onHideReadingHint: (sessionId: string) => void;
  readonly loadingLabel?: string | undefined;
  readonly reference: ProjectPanelReference | undefined;
  readonly references: ProjectPanelReferences;
  readonly projectName: string;
  readonly chatClassName: string;
  readonly chatHidden?: boolean | undefined;
  readonly chatAriaLabel?: string | undefined;
  readonly chatVisible: boolean;
  readonly focus: ConversationFocusTarget | undefined;
  readonly errorBoundaryResetKey: string;
  readonly errorBoundaryScope: string;
  readonly slotName:
    | "projects.main.conversation"
    | "projects.execution.conversation";
  readonly onContentCommit: (committed: boolean) => void;
  readonly SessionProvider: ComponentType<{
    readonly session: ProjectPanelReference["reference"];
    readonly children: ReactNode;
  }>;
  readonly renderSlot: PropsRenderSlots<
    | "projects.main.conversation"
    | "projects.execution.conversation"
    | "projects.main.model"
  >["renderSlot"];
  readonly renderConversation?: RenderConversationFn | undefined;
  readonly t: Translate;
}

export function ConversationSeatPane({
  seatRole,
  regionRef,
  hidden,
  panelId,
  tabId,
  splitConversations,
  ariaLabel,
  headingLabel,
  onFocusCapture,
  notices,
  readingHintSessionId,
  readingHints,
  onOpenReadingHint,
  onHideReadingHint,
  loadingLabel,
  reference,
  references,
  projectName,
  chatClassName,
  chatHidden,
  chatAriaLabel,
  chatVisible,
  focus,
  errorBoundaryResetKey,
  errorBoundaryScope,
  slotName,
  onContentCommit,
  SessionProvider,
  renderSlot,
  renderConversation,
  t,
}: ConversationSeatPaneProps): ReactNode {
  return (
    <section
      ref={regionRef}
      tabIndex={-1}
      hidden={hidden}
      id={panelId}
      role={splitConversations ? "region" : "tabpanel"}
      aria-labelledby={splitConversations ? undefined : tabId}
      onFocusCapture={onFocusCapture}
      className="dsh-projects__conversation-seat"
      data-role={seatRole}
      aria-label={ariaLabel}
    >
      <div
        className="dsh-projects__conversation-heading"
        hidden={!splitConversations}
      >
        <Tag className="dsh-projects__conversation-role" tone="quiet">
          {headingLabel}
        </Tag>
      </div>
      {notices}
      {readingHintSessionId !== undefined && (
        <ReadingHintBanner
          hint={readingHints[readingHintSessionId]}
          t={t}
          onOpen={onOpenReadingHint}
          onHide={() => onHideReadingHint(readingHintSessionId)}
        />
      )}
      {loadingLabel !== undefined && (
        <LoadingState label={loadingLabel} rows={1} />
      )}
      {reference !== undefined && (
        <div
          hidden={chatHidden}
          className={chatClassName}
          aria-label={chatAriaLabel}
        >
          <ErrorBoundary
            resetKey={errorBoundaryResetKey}
            translate={t}
            scope={errorBoundaryScope}
          >
            <ProjectConversationReady
              t={t}
              ready={references.inputReady}
              commitKey={references}
              onContentCommit={onContentCommit}
            >
              {renderConversation === undefined ? (
                <SessionProvider session={reference.reference}>
                  {renderSlot(slotName, { focus })}
                </SessionProvider>
              ) : (
                renderConversation(reference, {
                  readOnly: reference.readOnly,
                  projectName,
                  visible: chatVisible,
                  focus,
                })
              )}
            </ProjectConversationReady>
          </ErrorBoundary>
        </div>
      )}
    </section>
  );
}
