/** Project settings modal shell, navigation/tabs, and feature settings forms. */
export const settingsStyles = `
/* Shared settings form compositions retained from P2. */
.dsp-settings-section, .projects-feature-settings { min-width: 0; margin: 0; padding: 16px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); }
.dsp-settings-section > h3, .projects-feature-settings > h2 { margin: 0 0 12px; font-weight: 500; }
.dsp-settings-description, .projects-feature-settings > p { margin: 8px 0 16px; color: var(--dsw-alias-label-secondary); }
.dsp-settings-form { display: grid; gap: 12px; max-width: 760px; }
.projects-feature-settings fieldset { display: grid; gap: 12px; min-width: 0; margin: 0; padding: 0; border: 0; }
.dsp-settings-help { margin: 12px 0 16px; color: var(--dsw-alias-label-secondary); }
.dsp-settings-help summary { width: fit-content; max-width: 100%; }
.dsp-settings-help p { margin: 12px 0 0; }
.dsp-settings-model-grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(160px, 1fr); gap: 12px; max-width: 760px; }
.dsp-settings-model-grid > button { justify-self: start; }
.dsp-settings-object-heading p { margin: 8px 0 12px; color: var(--dsw-alias-label-secondary); }
.dsp-settings-saved-value { margin: 12px 0; }
.dsp-settings-saved-prose { margin: 16px 0; }
@media (max-width: 700px) {
  .dsp-settings-model-grid { grid-template-columns: 1fr; }
  .dsp-settings-object-heading { flex-wrap: wrap; gap: 4px; }
}
/* The rc.3 settings page is not public: reproduce its documented shell only. */
.projects-ui__settings.projects-ui__settings { display: flex; flex-direction: row; gap: 0; width: 800px; height: min(800px, calc(100vh - 2 * max(24px, var(--dsh-frame-overlay-top, 24px)))); max-width: calc(100vw - 48px); padding: 0; border-radius: 28px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-prominent); font-family: var(--dsw-font-family); font-size: var(--dsh-content-font-size, 14px); line-height: calc(22px + var(--dsh-content-font-delta, 0px)); --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2); }
.projects-ui__settings-nav { flex: none; gap: 18px; width: 188px; padding: 22px 12px 0; box-sizing: border-box; overflow-y: auto; }
.projects-ui__settings-nav-title { padding: 0 12px; font-size: 16px; line-height: 24px; font-weight: 500; }
.projects-ui__settings-nav-list { gap: 4px; overflow-y: auto; }
.projects-ui__settings-project-name { overflow-wrap: anywhere; }
.projects-ui__settings-nav-item { background: transparent; gap: 8px; flex: none; justify-content: flex-start; min-height: 40px; height: auto; padding: 9px 16px 9px 12px; border-radius: 12px; }
.projects-ui__settings-nav-item:hover { background: var(--dsw-specific-sidebar-nav-item-hover); }
.projects-ui__settings-nav-item[data-active='true'] { background: var(--dsw-specific-sidebar-nav-item-active); }
.projects-ui__settings-main { flex: 1; min-width: 0; container: projects-settings / inline-size; }
.projects-ui__settings-head { flex: none; display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; height: 54px; padding: 20px 14px 8px 10px; box-sizing: border-box; }
.projects-ui__settings-head > div { font-size: 16px; line-height: 24px; font-weight: 500; }
.projects-ui__settings-close { flex: none; margin-left: auto; }
.projects-ui__settings-body { flex: 1; min-height: 0; min-width: 0; padding: 0 24px 24px; overflow-y: auto; overscroll-behavior: contain; }
.projects-ui__settings-footer { flex: none; justify-content: flex-end; padding: 16px 24px 24px; }
.projects-ui__settings-footer > span { margin-right: auto; overflow-wrap: anywhere; }
.projects-ui__settings-body .projects-ui__settings-section-heading, .projects-ui__settings-body .projects-feature-settings .dsp-settings-object-heading h3 { margin: 0; font-size: 18px; line-height: 24px; font-weight: 600; }
.projects-ui__settings-tabs { display: none; flex: none; min-width: 0; padding: 0 16px 12px; overflow-x: auto; }
.projects-ui__settings-tab-items { width: 100%; min-width: max-content; }
.projects-ui__settings-content { display: flex; flex-direction: column; min-width: 0; max-width: 760px; }
.projects-ui__settings-row { gap: 12px; }
.dsp-settings-basics, .dsp-settings-models { display: grid; gap: 16px; }
.dsp-settings-model-row { display: grid; grid-template-columns: minmax(120px, 160px) minmax(0, 1fr); gap: 16px; align-items: start; }
.dsp-settings-model-label { margin: 0; font-size: inherit; font-weight: 500; }
.dsp-settings-model-label p { margin: 4px 0 0; font-size: var(--projects-key-text-size); line-height: var(--projects-key-text-leading); font-weight: 400; color: var(--dsw-alias-label-secondary); }
.dsp-settings-inline-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 20px; font-size: var(--projects-key-text-size); line-height: var(--projects-key-text-leading); }
.dsp-settings-inline-status:empty { display: none; }
.dsp-settings-session-row { display: grid; grid-template-columns: minmax(100px, 160px) minmax(0, 1fr); align-items: center; gap: 16px; }
.dsp-settings-location { display: grid; gap: 8px; }
.dsp-settings-location .dsp-settings-saved-value { margin: 0; }
.dsp-settings-direct-instructions { min-width: 0; }
.dsp-settings-models .projects-feature-settings { padding: 0; border: 0; }
.projects-ui__settings-body :is(.dsp-settings-basics, .dsp-settings-models) > .projects-ui__settings-section-heading,
.projects-ui__settings-body .dsp-settings-models .dsp-settings-object-heading h3 { font-size: var(--dsh-content-font-size, 14px); line-height: calc(22px + var(--dsh-content-font-delta, 0px)); }
@container projects-settings (max-width: 520px) {
  .dsp-settings-model-row, .dsp-settings-session-row { grid-template-columns: minmax(0, 1fr); gap: 8px; }
}
.projects-ui__settings-section-intro { margin: 0 0 12px; color: var(--dsw-alias-label-secondary); }
.projects-ui__settings-nav-icon { display: inline-flex; flex: none; }
@media (max-width: 699px) {
  .projects-ui__settings-nav { display: none; }
  .projects-ui__settings-tabs { display: block; }
  .projects-ui__settings-body { padding: 0 16px 16px; }
  .projects-ui__settings-footer { padding: 16px; }
}
`;
