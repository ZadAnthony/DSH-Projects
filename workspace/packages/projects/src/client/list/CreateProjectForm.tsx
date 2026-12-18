import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import {
  Button,
  DiscardConfirmModal,
  ErrorState,
  IconFolderOpenOutlineRegular,
  Input,
  isElementFocusable,
  Modal,
  StateDot,
  Textarea,
} from "../ui/index.ts";

type Translate = PropsLocale<"projects">["t"];

export interface ProjectWorkspaceError {
  readonly reason:
    | "absolute-required"
    | "not-found"
    | "not-directory"
    | "unreadable";
  readonly message: string;
  readonly details?: unknown;
}

function workspaceCreationErrorKey(reason: ProjectWorkspaceError["reason"]) {
  return (
    {
      "absolute-required": "create.workspace.error.absoluteRequired",
      "not-found": "create.workspace.error.notFound",
      "not-directory": "create.workspace.error.notDirectory",
      unreadable: "create.workspace.error.unreadable",
    } as const
  )[reason];
}

export function CreateProjectForm({
  t,
  busy,
  error,
  errorDetails,
  workspaceError,
  onWorkspaceChange,
  onSubmit,
  onCancel,
  pickWorkspaceDirectory,
}: {
  readonly t: Translate;
  readonly busy: boolean;
  readonly pickWorkspaceDirectory?: (() => Promise<string | null>) | undefined;
  readonly error?: string | undefined;
  readonly errorDetails?: string | undefined;
  readonly workspaceError?: ProjectWorkspaceError | undefined;
  readonly onWorkspaceChange: () => void;
  readonly onSubmit: (input: {
    readonly name: string;
    readonly instructions: string;
    readonly workspace: string;
  }) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const workspaceFieldId = useId();
  const nameFieldId = useId();
  const instructionsFieldId = useId();
  const instructionsHelpId = useId();
  const formId = useId();
  const nameErrorId = useId();
  const workspaceErrorId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const workspaceInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const input = workspaceInput.current;
    if (workspaceError !== undefined && !busy && isElementFocusable(input))
      input.focus({ preventScroll: true });
  }, [workspaceError, busy]);
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [nameInvalid, setNameInvalid] = useState(false);
  const [workspace, setWorkspace] = useState("");
  const [discardOpen, setDiscardOpen] = useState(false);
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [directoryError, setDirectoryError] = useState<string>();
  const directoryRequest = useRef(0);
  useEffect(
    () => () => {
      directoryRequest.current++;
    },
    [],
  );
  const chooseDirectory = async (): Promise<void> => {
    if (pickWorkspaceDirectory === undefined || busy || choosingDirectory)
      return;
    const request = ++directoryRequest.current;
    setChoosingDirectory(true);
    setDirectoryError(undefined);
    try {
      const path = await pickWorkspaceDirectory();
      if (request === directoryRequest.current && path !== null) {
        setWorkspace(path);
        onWorkspaceChange();
      }
    } catch {
      if (request === directoryRequest.current)
        setDirectoryError(t("create.workspace.choose.error"));
    } finally {
      if (request === directoryRequest.current) setChoosingDirectory(false);
    }
  };
  const requestClose = (): void => {
    if (busy) return;
    if (name !== "" || instructions !== "" || workspace !== "")
      setDiscardOpen(true);
    else onCancel();
  };
  return (
    <>
      <Modal
        open
        title={t("create.title")}
        closeLabel={t("create.cancel")}
        onClose={requestClose}
        className="dsh-projects__create-dialog"
        contentClassName="dsh-projects__create-content"
        footer={
          <>
            <Button
              variant="outline"
              size="md"
              type="button"
              disabled={busy}
              onClick={requestClose}
            >
              {t("create.cancel")}
            </Button>
            <Button
              variant="primary"
              size="md"
              type="submit"
              form={formId}
              disabled={busy}
            >
              {busy && <StateDot state="ongoing" />}
              {t("create.submit")}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className="dsp-form-section dsh-projects__create-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            if (name.trim() === "") {
              setNameInvalid(true);
              nameInput.current?.focus();
              return;
            }
            setNameInvalid(false);
            onSubmit({ name, instructions, workspace });
          }}
        >
          {error !== undefined && (
            <ErrorState
              inline
              title={error}
              diagnostic={
                errorDetails === undefined
                  ? undefined
                  : { label: t("create.errorDetails"), content: errorDetails }
              }
            />
          )}
          <div className="dsh-projects__field dsp-field">
            <label htmlFor={nameFieldId}>{t("create.name.label")}</label>
            <Input
              id={nameFieldId}
              ref={nameInput}
              data-modal-autofocus
              required
              aria-invalid={nameInvalid || undefined}
              aria-describedby={nameInvalid ? nameErrorId : undefined}
              value={name}
              placeholder={t("create.name.placeholder")}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value);
                if (event.target.value.trim() !== "") setNameInvalid(false);
              }}
            />
            {nameInvalid && (
              <span
                id={nameErrorId}
                className="projects-ui__field-error"
                role="alert"
              >
                {t("whole.panel.projectNameRequired")}
              </span>
            )}
          </div>
          <div className="dsh-projects__field dsp-field">
            <label htmlFor={instructionsFieldId}>
              {t("create.instructions.label")}
            </label>
            <Textarea
              id={instructionsFieldId}
              rows={6}
              value={instructions}
              disabled={busy}
              aria-describedby={instructionsHelpId}
              placeholder={t("create.instructions.placeholder")}
              onChange={(event) => setInstructions(event.target.value)}
            />
            <small id={instructionsHelpId}>
              {t("create.instructions.note")}
            </small>
          </div>
          <div className="dsh-projects__field dsp-field">
            <label htmlFor={workspaceFieldId}>
              {t("create.workspace.label")}
            </label>
            <span className="dsh-projects__workspace-picker">
              {pickWorkspaceDirectory !== undefined && (
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  icon={<IconFolderOpenOutlineRegular size={16} />}
                  disabled={busy || choosingDirectory}
                  onClick={() => {
                    void chooseDirectory();
                  }}
                >
                  {t(
                    choosingDirectory
                      ? "create.workspace.choosing"
                      : "create.workspace.choose",
                  )}
                </Button>
              )}
              <Input
                id={workspaceFieldId}
                ref={workspaceInput}
                aria-invalid={workspaceError !== undefined || undefined}
                aria-describedby={
                  workspaceError === undefined ? undefined : workspaceErrorId
                }
                value={workspace}
                placeholder={t("create.workspace.placeholder")}
                disabled={busy}
                onChange={(event) => {
                  setWorkspace(event.target.value);
                  onWorkspaceChange();
                }}
              />
            </span>
            {workspaceError !== undefined && (
              <ErrorState
                inline
                id={workspaceErrorId}
                title={t(workspaceCreationErrorKey(workspaceError.reason))}
                diagnostic={{
                  label: t("create.errorDetails"),
                  content: JSON.stringify(
                    {
                      message: workspaceError.message,
                      details: workspaceError.details,
                    },
                    null,
                    2,
                  ),
                }}
              />
            )}
            {directoryError !== undefined && (
              <ErrorState inline title={directoryError} />
            )}
            <span className="dsh-projects__hint">
              {t("create.workspace.note")}
            </span>
          </div>
        </form>
      </Modal>
      <DiscardConfirmModal
        open={discardOpen}
        title={t("create.discard.title")}
        description={t("create.discard.description")}
        cancelLabel={t("create.discard.keep")}
        confirmLabel={t("create.discard.submit")}
        cancelVariant="ghost"
        onCancel={() => setDiscardOpen(false)}
        onConfirm={onCancel}
      />
    </>
  );
}
