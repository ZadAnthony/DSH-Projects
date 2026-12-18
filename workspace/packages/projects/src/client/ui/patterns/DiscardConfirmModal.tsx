import type { ReactNode } from "react";
import { Button, Modal } from "../primitives.tsx";

export interface DiscardConfirmModalProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string;
  readonly cancelLabel: string;
  readonly confirmLabel: string;
  readonly closeLabel?: string;
  readonly cancelVariant?: "outline" | "ghost";
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly children?: ReactNode;
}

/** Reusable unsaved-changes discard confirmation dialog built on host Modal + Button primitives. */
export function DiscardConfirmModal({
  open,
  title,
  description,
  cancelLabel,
  confirmLabel,
  closeLabel,
  cancelVariant = "outline",
  onCancel,
  onConfirm,
  children,
}: DiscardConfirmModalProps): ReactNode {
  if (!open) return null;
  const footer = (
    <>
      <Button
        variant={cancelVariant}
        size="md"
        type="button"
        data-modal-autofocus
        onClick={onCancel}
      >
        {cancelLabel}
      </Button>
      <Button
        variant="primary"
        size="md"
        type="button"
        onClick={onConfirm}
      >
        {confirmLabel}
      </Button>
    </>
  );
  if (children === undefined) {
    return (
      <Modal
        open
        title={title}
        description={description}
        closeLabel={closeLabel ?? cancelLabel}
        onClose={onCancel}
        footer={footer}
      />
    );
  }
  return (
    <Modal
      open
      title={title}
      description={description}
      closeLabel={closeLabel ?? cancelLabel}
      onClose={onCancel}
      footer={footer}
    >
      {children}
    </Modal>
  );
}
