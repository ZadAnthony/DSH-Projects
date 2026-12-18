/** Saved overview board, usage breakdown panel/tables, and schedule panel/modals. */
export const overviewStyles = `
/* Saved board blocks retain their order, full content, source facts and tables. */
.dsh-overview-panel { gap: 12px; padding: 16px; overflow: auto; }
.dsh-overview-block { display: grid; gap: 12px; min-width: 0; padding: 16px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }
.dsh-overview-content { gap: 12px; }
.dsh-overview-block ul { margin: 0; padding-left: 16px; }
.dsh-overview-row { display: grid; gap: 8px; min-width: 0; padding: 8px 0; }
.dsh-overview-row dl { display: grid; gap: 8px; margin: 0; }
.dsh-overview-table { overflow: auto; min-width: 0; }
.dsh-overview-board table { width: 100%; min-width: 360px; border-collapse: collapse; font: inherit; }
.dsh-overview-board th, .dsh-overview-board td { min-width: 96px; padding: 8px 12px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); text-align: left; vertical-align: top; }
.dsh-overview-board th { font-weight: 500; overflow-wrap: anywhere; }
.dsh-overview-board tbody th { color: var(--dsw-alias-label-primary); }
.dsh-overview-links { align-items: flex-start; }
.dsh-overview-links button { color: var(--dsw-alias-state-business-primary); }
/* Usage uses one reported denominator; SVG attributes carry actual segment widths. */
.dsh-usage-panel { gap: 24px; container-type: inline-size; }
.dsh-usage-heading h2, .dsh-usage-panel h3 { margin: 0; font: inherit; font-weight: 500; }
.dsh-usage-filters { gap: 16px; align-items: end; }
.dsh-usage-filter-actions { display: flex; flex-wrap: wrap; gap: 8px; grid-column: 1 / -1; }
.dsh-usage-scope-heading { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.dsh-usage-primary-metrics, .dsh-usage-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; margin: 0; font-variant-numeric: tabular-nums; }
.dsh-usage-primary-metrics dd { margin: 4px 0 0; font-size: 20px; line-height: 28px; font-weight: 500; overflow-wrap: anywhere; }
.dsh-usage-metrics dd { margin: 4px 0 0; overflow-wrap: anywhere; }
.dsh-usage-stack { display: block; width: 100%; height: 8px; overflow: hidden; border-radius: 4px; }
.dsh-usage-stack [data-role='main'], .dsh-usage-legend [data-role='main'] { --usage-color: var(--dsw-alias-state-business-primary); }
.dsh-usage-stack [data-role='execution'], .dsh-usage-legend [data-role='execution'] { --usage-color: var(--dsw-alias-state-business-tertiary); }
.dsh-usage-stack [data-role='memory'], .dsh-usage-legend [data-role='memory'] { --usage-color: var(--dsw-alias-label-secondary); }
.dsh-usage-stack [data-role='session-manager'], .dsh-usage-legend [data-role='session-manager'] { --usage-color: var(--dsw-alias-label-tertiary); }
.dsh-usage-stack rect { fill: var(--usage-color); }
.dsh-usage-legend { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.dsh-usage-legend > li { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.dsh-usage-swatch { width: 8px; height: 8px; border-radius: 4px; background: var(--usage-color); }
.dsh-usage-table { max-width: 100%; overflow: auto; }
.dsh-usage-table table { width: 100%; min-width: 680px; border-collapse: collapse; font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); font-variant-numeric: tabular-nums; }
.dsh-usage-table th, .dsh-usage-table td { padding: 12px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); text-align: right; vertical-align: top; white-space: nowrap; }
.dsh-usage-table thead th { font-weight: 500; }
.dsh-usage-table th:first-child { min-width: 144px; max-width: 240px; text-align: left; white-space: normal; overflow-wrap: anywhere; }
.dsh-usage-details { min-width: 0; }
.dsh-usage-details ul { padding-left: 16px; }
.dsh-usage-details li { overflow-wrap: anywhere; }
.dsh-usage-row-label { display: grid; gap: 4px; }
.dsh-usage-row-status { color: var(--dsw-alias-label-secondary); font-size: var(--projects-key-text-size); line-height: var(--projects-key-text-leading); white-space: normal; overflow-wrap: anywhere; }
@container (max-width: 460px) { .dsh-usage-filters { grid-template-columns: minmax(0, 1fr); } }
/* Schedule rows, receipts and the native 440 editor keep independent boundaries. */
.dsh-schedule-modal { width: min(440px, 100%); max-height: 100%; }
.dsh-schedule-modal-content, .dsh-schedule-manager-content { min-height: 0; overflow: auto; }
.dsh-schedule-manager-modal { width: 800px; max-width: 100%; max-height: 100%; }
.dsh-schedule-manager-content .dsh-schedule-panel { box-sizing: border-box; }
.dsh-schedule-panel { width: 100%; padding: 16px; container-type: inline-size; }
.dsh-schedule-panel :is(h2, h3, h4, p) { overflow-wrap: anywhere; }
.dsh-schedule-header p, .dsh-schedule-detail-heading p { margin-top: 4px; }
.dsh-schedule-availability, .dsh-schedule-notice { padding: 12px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; }
.dsh-schedule-workspace { display: grid; gap: 24px; min-width: 0; }
.dsh-schedule-item-row { padding: 8px; border-radius: 12px; }
.dsh-schedule-item-row[data-selected='true'] { background: var(--dsw-alias-bg-layer-1); }
.dsh-schedule-item.dsh-schedule-item { gap: 4px; width: 100%; padding: 8px; border: .5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
.dsh-schedule-item-heading { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.dsh-schedule-item-chevron { flex: none; margin-inline-start: auto; align-self: center; color: var(--dsw-alias-label-secondary); }
.dsh-schedule-item-actions { flex: none; flex-wrap: nowrap; }
.dsh-schedule-next { padding: 8px 12px; border-radius: 12px; background: var(--dsw-alias-bg-module-platform); }
.dsh-schedule-caption { display: block; }
.dsh-schedule-run { display: grid; gap: 8px; min-width: 0; padding: 12px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
.dsh-schedule-run-tag { max-width: 100%; white-space: normal; }
.dsh-schedule-rule { margin-top: 16px; }
.dsh-schedule-weekdays { display: flex; flex-wrap: wrap; gap: 8px 12px; min-width: 0; margin: 0; padding: 8px 12px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; }
.dsh-schedule-weekdays legend { padding: 0 4px; }
.dsh-schedule-overview { padding: 0; gap: 12px; }
@container (max-width: 480px) { .dsh-schedule-row, .dsh-schedule-item-row { grid-template-columns: minmax(0, 1fr); } .dsh-schedule-item-actions { flex-wrap: wrap; justify-content: flex-end; } }
@media (max-width: 479px) { .dsh-schedule-row { grid-template-columns: minmax(0, 1fr); } }
`;
