import { useId, type ReactNode } from "react";
import { SegmentedTabs } from "../primitives.tsx";

export type StatusSegmentedTabValue = "active" | "archived";

export interface StatusSegmentedTabsProps {
  readonly label: string;
  readonly value: StatusSegmentedTabValue;
  readonly activeLabel: string;
  readonly archivedLabel: string;
  readonly onChange: (value: StatusSegmentedTabValue) => void;
  readonly tabsClassName?: string;
  readonly panelClassName?: string;
  readonly toolbarClassName?: string;
  readonly toolbarLeading?: ReactNode;
  readonly panelBusy?: boolean;
  readonly children: ReactNode;
}

/** Active/Archived segmented tab bar paired with its hidden and visible ARIA tabpanels. */
export function StatusSegmentedTabs({
  label,
  value,
  activeLabel,
  archivedLabel,
  onChange,
  tabsClassName = "dsh-projects__filter",
  panelClassName = "dsh-projects__filter-panel",
  toolbarClassName,
  toolbarLeading,
  panelBusy,
  children,
}: StatusSegmentedTabsProps): ReactNode {
  const filterId = useId();
  const inactive: StatusSegmentedTabValue =
    value === "archived" ? "active" : "archived";
  const tabs = (
    <SegmentedTabs
      className={tabsClassName}
      label={label}
      value={value}
      items={[
        {
          value: "active",
          label: activeLabel,
          id: `${filterId}-active`,
          panelId: `${filterId}-active-panel`,
        },
        {
          value: "archived",
          label: archivedLabel,
          id: `${filterId}-archived`,
          panelId: `${filterId}-archived-panel`,
        },
      ]}
      onChange={onChange}
    />
  );

  return (
    <>
      {toolbarLeading !== undefined || toolbarClassName !== undefined ? (
        <div className={toolbarClassName}>
          {toolbarLeading}
          {tabs}
        </div>
      ) : (
        tabs
      )}
      <div
        hidden
        role="tabpanel"
        id={`${filterId}-${inactive}-panel`}
        aria-labelledby={`${filterId}-${inactive}`}
      />
      <div
        className={panelClassName}
        role="tabpanel"
        aria-busy={panelBusy || undefined}
        id={`${filterId}-${value}-panel`}
        aria-labelledby={`${filterId}-${value}`}
      >
        {children}
      </div>
    </>
  );
}
