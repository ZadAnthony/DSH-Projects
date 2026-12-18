/** Shared field, list-row, action, state, skeleton, notice, and link primitives. */
export const primitivesStyles = `
.projects-ui__list-row { position: relative; gap: 14px; min-width: 0; min-height: 64px; margin: 0; padding: 8px; border-radius: 20px; background: transparent; }
.projects-ui__list-row:disabled, .projects-ui__textarea:disabled { opacity: .4; cursor: not-allowed; }
.projects-ui__list-row-icon { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 48px; height: 48px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 16px; background: var(--dsw-alias-state-business-tertiary); color: var(--dsw-alias-state-business-primary); }
.projects-ui__list-row-end { flex: none; }
.projects-ui__list-row--compact { min-height: 48px; gap: 12px; border-radius: 12px; }
.projects-ui__list-title, .dsh-projects__project-name { display: block; font-size: var(--dsh-content-font-size, 14px); line-height: calc(20px + var(--dsh-content-font-delta, 0px)); font-weight: 500; }
.projects-ui__list-description, .dsh-projects__project-workspace { display: block; color: var(--dsw-alias-label-secondary); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(18px + var(--dsh-content-font-delta-secondary, 0px)); }
.projects-ui__icon-action { width: 28px; padding: 0; flex: none; color: var(--dsw-alias-label-secondary); }
.projects-ui__icon-action--primary { color: var(--dsw-alias-label-primary); }
.projects-ui__action-menu-trigger[aria-expanded="true"]:where(:not(:disabled)) { background: var(--dsw-alias-interactive-bg-hover); }
/* Shared field and state patterns; these are the host's missing compositions. */
.projects-ui__field, .dsp-field { display: grid; align-content: start; gap: 8px; min-width: 0; font-weight: 500; }
.projects-ui__field > small, .dsp-field > small { font-weight: 400; }
.projects-ui__field-error, .projects-ui__field-status { margin: 0; font-weight: 400; overflow-wrap: anywhere; }
.projects-ui__field-status { font-size: 12px; line-height: 18px; }
.projects-ui__field-error :is(.projects-ui__state-title, .projects-ui__state-description) { color: inherit; font-size: inherit; line-height: inherit; }
.projects-ui__textarea { box-sizing: border-box; display: block; width: 100%; min-width: 0; min-height: 96px; padding: 8px 12px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family); resize: vertical; transition: border-color .2s ease; }
.projects-ui__textarea::placeholder { color: var(--dsw-alias-label-dimmed); }
.projects-ui__textarea:focus { border-color: var(--dsw-alias-state-business-primary); }
.projects-ui__select { position: relative; display: inline-flex; width: 100%; min-width: 0; }
.projects-ui__select-anchor, .dsp-memory-search { width: 100%; min-width: 0; }
.projects-ui__select-trigger { width: 100%; min-width: 0; justify-content: space-between; height: 32px; padding: 0 8px; }
.projects-ui__native-field { inset: 0 auto auto 0; margin: 0; padding: 0; border: 0; opacity: 0; pointer-events: none; }
.projects-ui__empty, .projects-ui__error, .projects-ui__tool-card { display: flex; flex-direction: column; min-width: 0; color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family); overflow-wrap: anywhere; }
.projects-ui__empty, .projects-ui__error { box-sizing: border-box; align-items: center; gap: 12px; min-height: 208px; padding: 48px 20px; text-align: center; }
.projects-ui__state-icon { display: inline-flex; color: var(--dsw-alias-label-tertiary); }
.projects-ui__state-icon > svg { width: 32px; height: 32px; }
.projects-ui__state-title { margin: 0; font-weight: 500; }
.projects-ui__state-description { margin: 0; color: var(--dsw-alias-label-secondary); }
.projects-ui__state-actions { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
.projects-ui__loading { display: grid; gap: 12px; width: 100%; min-width: 0; padding: 16px 0; color: var(--dsw-alias-label-secondary); }
.projects-ui__loading-inline { display: inline-flex; align-items: center; gap: 8px; min-height: 28px; width: auto; padding: 0; }
.projects-ui__loading-list { box-sizing: border-box; display: grid; align-content: start; gap: 12px; min-height: 208px; }
.projects-ui__loading-label { display: inline-flex; align-items: center; gap: 8px; }
.projects-ui__skeleton { display: block; width: 100%; height: 12px; border-radius: 4px; background: var(--dsw-alias-bg-skeleton); animation: projects-ui-pulse 2s ease-in-out infinite; }
.projects-ui__skeleton-row { display: grid; align-content: center; gap: 8px; min-height: 36px; }
.projects-ui__skeleton-short { width: 55%; }
@keyframes projects-ui-pulse { 50% { opacity: .4; } }
@media (prefers-reduced-motion: reduce) {
  .projects-ui__textarea { transition: none; }
  .projects-ui__skeleton { animation: none; }
}
.projects-ui__memory-notice { display: flex; flex: none; align-items: center; gap: 8px; width: calc(100% - 32px); max-width: calc(var(--dsh-composer-card-max-width, 952px) - 16px); min-width: 0; margin: 0 auto; padding: 4px 8px 4px 12px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-lg, 12px); background-color: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-panel); overflow-wrap: anywhere; }
.projects-ui__memory-notice > svg { flex: none; width: 16px; height: 16px; }
.projects-ui__memory-notice > span { flex: 1; min-width: 0; }
.projects-ui__main-welcome { text-align: center; font-family: var(--dsw-font-family); }
.projects-ui__main-welcome-page-title { margin: 0; max-width: 100%; font: inherit; overflow-wrap: anywhere; }
.projects-ui__main-welcome-description { margin: 0; color: var(--dsw-alias-label-secondary); font-size: var(--dsh-content-font-size, 14px); line-height: calc(22px + var(--dsh-content-font-delta, 0px)); overflow-wrap: anywhere; }
.projects-ui__visually-hidden { padding: 0; border: 0; white-space: nowrap; }
/* Semantic anchors follow the host Markdown link palette and focus treatment. */
.projects-ui__source-link { color: var(--dsw-alias-link); font-weight: 500; text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
.projects-ui__source-link:hover, .projects-ui__source-link:focus { outline: none; text-decoration: underline dotted var(--dsw-alias-link); text-underline-offset: 3px; }
.projects-ui__source-link:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }
.projects-ui__notice-details > summary { min-height: 28px; cursor: pointer; color: var(--dsw-alias-label-secondary); }
.projects-ui__notice-details > summary:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; border-radius: 4px; }
.projects-ui__domain-notices .projects-ui__field-error { font-size: inherit; line-height: inherit; }
`;
