/** Shared memory split layout, directory list, detail editor, sources, and evidence. */
export const memoryStyles = `
/* Memory keeps one editor owner; the breakpoint changes visibility only. */
.projects-memory-layout { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 16px; }
.dsp-memory-list { display: flex; flex-direction: column; align-self: start; gap: 8px; min-width: 0; max-height: 60dvh; overflow-y: auto; overscroll-behavior: contain; padding-right: 16px; border-right: 0.5px solid var(--dsw-alias-border-l3); }
.dsp-memory-list-heading { padding: 8px; }
.dsp-memory-filter { display: flex; flex-wrap: wrap; gap: 4px; }
.dsp-memory-list-item.dsp-memory-list-item { gap: 8px; width: 100%; padding: 12px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
.dsp-memory-list-item.dsp-memory-list-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dsp-memory-list-item.dsp-memory-list-item:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
.dsp-memory-list-item.dsp-memory-list-item[aria-current='true'] { background: var(--dsw-specific-sidebar-nav-item-active); border-color: var(--dsw-alias-border-l4); color: var(--dsw-alias-label-primary); }
.dsp-memory-entry-arrow { width: 16px; height: 16px; flex: none; margin-inline-start: auto; color: var(--dsw-alias-label-secondary); }
.dsp-memory-item-title { width: 100%; flex-wrap: nowrap; }
.dsp-memory-item-summary { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; color: var(--dsw-alias-label-secondary); }
.dsp-memory-item-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; margin: 0; }
.dsp-memory-back, .dsp-memory-resume { display: none; }
.dsp-memory-resume { align-self: flex-start; max-width: 100%; height: auto; white-space: normal; overflow-wrap: anywhere; text-align: left; }
.dsp-memory-edit-form legend { margin-bottom: 16px; padding: 0; font-weight: 500; }
.projects-memory small { overflow-wrap: anywhere; }
.dsp-memory-sources, .dsp-memory-detail-footer { margin-top: 24px; }
.dsp-memory-sources > h3 { margin: 0 0 8px; font: inherit; font-weight: 500; }
.projects-memory-source, .dsp-memory-detail-footer { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.projects-memory-source { margin: 12px 0; }
.dsp-memory-source-locator { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
.dsp-memory-evidence { margin-top: 16px; padding: 16px; border-radius: 12px; background: var(--dsw-alias-bg-module-platform); }
.dsp-memory-source-text { max-height: 432px; margin: 16px 0; overflow: auto; font: inherit; }
.dsp-memory-evidence .dsp-memory-source-text { min-width: 0; max-width: 100%; padding: 0; border: 0; border-radius: 0; background: transparent; }
@media (max-width: 899px) {
  .projects-memory-layout { grid-template-columns: minmax(0, 1fr); }
  .dsp-memory-list { max-height: none; overflow: visible; overscroll-behavior: auto; padding: 0; border: 0; }
  .projects-memory[data-memory-pane='list'] .dsp-memory-detail, .projects-memory[data-memory-pane='detail'] .dsp-memory-list { display: none; }
  .dsp-memory-back, .dsp-memory-resume { display: inline-flex; }
  .dsp-memory-back { margin-bottom: 12px; }
}
@media (max-width: 699px) { .projects-memory-row { grid-template-columns: minmax(0, 1fr); } }
`;
