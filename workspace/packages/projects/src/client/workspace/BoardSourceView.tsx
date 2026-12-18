import type { ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { OverviewSourceView } from "../../features/overview/contract.ts";
import { Button } from "../ui/index.ts";
import { formatUiDate } from "../ui/date-format.ts";

type Translate = PropsLocale<"projects">["t"];

export function BoardSourceView({
  boardSource,
  onOpenMemorySettings,
  t,
}: {
  readonly boardSource: OverviewSourceView;
  readonly onOpenMemorySettings: () => void;
  readonly t: Translate;
}): ReactNode {
  return (
    <div className="dsh-projects__side-body">
      <h3>{boardSource.label}</h3>
      {boardSource.message !== undefined && (
        <p role="status">{boardSource.message}</p>
      )}
      {boardSource.rows.map((row) => (
        <article key={row.id} className="dsh-projects__record">
          <h4>{row.title}</h4>
          {row.fields.map((field, index) => (
            <p key={index} className="dsh-projects__overview-value">
              <strong>
                {field.label}
                {t("p5.common.colon")}
              </strong>
              {field.value}
            </p>
          ))}
          {row.ownerUpdatedAt !== undefined && (
            <p>{formatUiDate(row.ownerUpdatedAt, t)}</p>
          )}
        </article>
      ))}
      {boardSource.reference.kind === "memory" && (
        <Button variant="outline" size="sm" onClick={onOpenMemorySettings}>
          {t("project.memory.editSettings")}
        </Button>
      )}
    </div>
  );
}
