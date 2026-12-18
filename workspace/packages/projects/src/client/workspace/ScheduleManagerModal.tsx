import {
  useMemo,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import { SchedulePanel } from "../../features/schedule/client.ts";
import type { NativeProjectSource } from "../../shared/source-types.ts";
import type { ProjectsPanelActions } from "../controller.ts";
import { DiscardConfirmModal, Modal } from "../ui/index.ts";

type Translate = PropsLocale<"projects">["t"];

export interface ScheduleWindowState {
  readonly sessionId?: string;
  readonly scheduleId?: string;
  readonly create?: boolean;
}

export interface ScheduleManagerModalProps {
  readonly projectId: string;
  readonly scheduleWindow: ScheduleWindowState | undefined;
  readonly setScheduleWindow: Dispatch<
    SetStateAction<ScheduleWindowState | undefined>
  >;
  readonly scheduleCloseConfirmation: boolean;
  readonly setScheduleCloseConfirmation: Dispatch<SetStateAction<boolean>>;
  readonly scheduleDirty: MutableRefObject<boolean>;
  readonly setScheduleViewRevision: Dispatch<SetStateAction<number>>;
  readonly scheduleActions: ProjectsPanelActions["scheduleActions"];
  readonly onOpenScheduleSource: (source: NativeProjectSource) => void;
  readonly onOpenSession: (sessionId: string) => void;
  readonly t: Translate;
}

export function ScheduleManagerModal({
  projectId,
  scheduleWindow,
  setScheduleWindow,
  scheduleCloseConfirmation,
  setScheduleCloseConfirmation,
  scheduleDirty,
  setScheduleViewRevision,
  scheduleActions,
  onOpenScheduleSource,
  onOpenSession,
  t,
}: ScheduleManagerModalProps): ReactNode {
  const open = scheduleWindow !== undefined;
  const modalScheduleActions = useMemo(
    () => (open ? scheduleActions(projectId) : undefined),
    [open, scheduleActions, projectId],
  );

  if (scheduleWindow === undefined || modalScheduleActions === undefined)
    return null;

  return (
    <>
      <Modal
        open
        title={t("p3.history.schedule.title")}
        className="dsh-projects-schedule dsp-theme dsh-schedule-manager-modal"
        contentClassName="dsh-schedule-manager-content"
        closeLabel={t("p3.history.schedule.close")}
        onClose={() => {
          if (scheduleDirty.current) {
            setScheduleCloseConfirmation(true);
            return;
          }
          scheduleDirty.current = false;
          setScheduleWindow(undefined);
          setScheduleViewRevision((previous) => previous + 1);
        }}
      >
        <SchedulePanel
          key={`${projectId}:${scheduleWindow.sessionId ?? "all"}`}
          translate={t}
          projectId={projectId}
          initialSessionId={scheduleWindow.sessionId}
          initialScheduleId={scheduleWindow.scheduleId}
          initialCreate={scheduleWindow.create}
          onDirtyChange={(dirty) => {
            scheduleDirty.current = dirty;
          }}
          actions={modalScheduleActions}
          onOpenSource={(source) => {
            if (
              source.kind !== "message" &&
              source.kind !== "tool" &&
              source.kind !== "native-event"
            )
              return;
            scheduleDirty.current = false;
            setScheduleCloseConfirmation(false);
            setScheduleWindow(undefined);
            setScheduleViewRevision((previous) => previous + 1);
            onOpenScheduleSource(source);
          }}
          onOpenSession={onOpenSession}
        />
      </Modal>
      <DiscardConfirmModal
        open={scheduleCloseConfirmation}
        title={t("p3.history.schedule.discard")}
        cancelLabel={t("create.discard.keep")}
        confirmLabel={t("create.discard.submit")}
        cancelVariant="ghost"
        onCancel={() => setScheduleCloseConfirmation(false)}
        onConfirm={() => {
          scheduleDirty.current = false;
          setScheduleCloseConfirmation(false);
          setScheduleWindow(undefined);
          setScheduleViewRevision((previous) => previous + 1);
        }}
      />
    </>
  );
}
