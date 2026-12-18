import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import {
  Button,
  IconChevronDownOutlineRegular,
  Menu,
} from "../ui/index.ts";
import type { ProjectSessionRecord } from "../../public-types.ts";

type Translate = PropsLocale<"projects">["t"];

export function ExecutionSessionSelector({
  sessions,
  selected,
  t,
  busy,
  onSelect,
  onShowAll,
}: {
  readonly sessions: readonly ProjectSessionRecord[];
  readonly selected: ProjectSessionRecord;
  readonly t: Translate;
  readonly busy: boolean;
  readonly onSelect: (session: ProjectSessionRecord) => void;
  readonly onShowAll: () => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const executions = sessions.filter((session) => session.role === "execution");
  return (
    <Menu
      className="dsh-projects__execution-selector"
      listClassName="dsh-projects__execution-menu"
      open={open}
      portal
      autoFocus
      selectedId={`session:${selected.id}`}
      onClose={() => setOpen(false)}
      items={[
        { id: "all", label: t("sessions.all") },
        ...([false, true] as const).flatMap((archived) => {
          const group = executions.filter(
            (session) => session.archived === archived,
          );
          return group.length === 0
            ? []
            : [
                { type: "separator" as const, id: `separator:${archived}` },
                {
                  type: "label" as const,
                  id: `group:${archived}`,
                  text: t(archived ? "list.filter.archived" : "list.filter.active"),
                },
                ...group.map((session) => ({
                  id: `session:${session.id}`,
                  label: (
                    <>
                      {session.archived
                        ? t("sessions.switch.archived", { name: session.title })
                        : session.title}
                      {session.id === selected.id && (
                        <span className="projects-ui__visually-hidden">
                          {t("sessions.switch.selected")}
                        </span>
                      )}
                    </>
                  ),
                })),
              ];
        }),
      ]}
      onSelect={(id) => {
        flushSync(() => setOpen(false));
        if (id === "all") onShowAll();
        else {
          const session = executions.find(
            (item) => `session:${item.id}` === id,
          );
          if (session !== undefined) onSelect(session);
        }
      }}
      anchor={
        <Button
          className="dsh-projects__execution-trigger"
          variant="ghost"
          size="sm"
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={busy}
          title={selected.title}
          aria-label={t("sessions.switch.current", { name: selected.title })}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="dsh-projects__execution-current-name">
            {selected.title}
          </span>
          <IconChevronDownOutlineRegular size={14} />
        </Button>
      }
    />
  );
}
