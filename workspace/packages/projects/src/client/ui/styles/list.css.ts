/** Projects list page, creation dialog, and deletion/lifecycle receipt views. */
export const listStyles = `
.dsh-projects__project-row-shell { display: flex; align-items: center; gap: 8px; }
.dsh-projects__project-row-shell > .dsh-projects__project-card { flex: 1; min-width: 0; }
.dsh-projects__project-row-shell .projects-ui__action-menu-trigger { flex: none; }
.dsh-projects__filter-panel > .dsh-projects__project-list-menu { display: block; width: 100%; min-width: 0; }
.dsh-projects__list-page { flex: 1; min-height: 0; overflow: auto; padding: 0 clamp(24px, 4vw, 48px); padding-bottom: 48px; }
.dsh-projects__list-column { display: flex; flex-direction: column; gap: 32px; width: 100%; max-width: 960px; margin: 0 auto; }
.dsh-projects__page-head { flex-wrap: wrap; padding-top: 28px; }
[data-platform='darwin'] .dsh-projects__list-column:not(.dsh-projects__deletion-page) > .dsh-projects__page-head { padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px)); }
.dsh-projects__page-head h1 { margin: 0; font-size: 20px; line-height: 28px; font-weight: 500; }
.dsh-projects__copy { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); }
.dsh-projects__list-tools { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; }
.dsh-projects__search { display: flex; align-items: center; gap: 8px; width: min(320px, 100%); min-width: 0; }
.dsh-projects__projects { display: flex; flex-direction: column; gap: 2px; }
.dsh-projects__project-meta { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; color: var(--dsw-alias-label-secondary); }
.dsh-projects__entry-arrow { display: inline-flex; flex: none; color: var(--dsw-alias-label-secondary); transform: rotate(180deg); }
@container projects-workspace (max-width: 560px) {
  .dsh-projects__list-tools { align-items: stretch; flex-direction: column; }
  .dsh-projects__search { width: 100%; }
  .dsh-projects__project-meta { max-width: 96px; overflow-wrap: anywhere; }
}
/* Keep creation's longer prose form inside the host overlay; footer actions stay reachable. */
.dsh-projects__create-dialog { width: min(560px, 100%); max-height: 100%; font-family: var(--dsw-font-family); font-size: var(--dsh-content-font-size, 14px); line-height: calc(22px + var(--dsh-content-font-delta, 0px)); }
.dsh-projects__create-content { min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; }
.dsh-projects__create-dialog > :last-child { flex-shrink: 0; }
.dsh-projects__create-content h2 { font-size: 18px; line-height: 26px; }
.dsh-projects__create-form.dsp-form-section { gap: 20px; padding-bottom: 4px; }
.dsh-projects__create-form .projects-ui__textarea { min-height: 152px; }
.dsh-projects__create-form .dsh-projects__hint { font-weight: 400; }
.dsh-projects__confirmation { width: 440px; max-width: 100%; }
/* Existing deletion confirmation and multi-axis receipts remain unchanged. */
.dsh-projects__lifecycle-report { flex: none; margin: 12px 16px; border: 0.5px solid var(--dsw-alias-border-l3); overflow-wrap: anywhere; }
.dsh-projects__lifecycle-report p { margin: 0 0 4px; }
.dsh-projects__lifecycle-report ul { padding-left: 16px; }
.dsh-projects__deletion-results { margin-top: 16px; border-top: 0.5px solid var(--dsw-alias-border-l3); }
.dsh-projects__deletion-result { margin: 12px 0; padding: 12px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); overflow-wrap: anywhere; }
.dsh-projects__deletion-result ul { padding-left: 16px; color: var(--dsw-alias-label-secondary); }
.dsp-deletion-results.dsp-deletion-results { display: grid; gap: 16px; min-width: 0; margin-top: 16px; padding-top: 16px; border-top: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.dsp-deletion-results .dsh-projects__deletion-result { display: grid; gap: 12px; min-width: 0; margin: 0; }
.dsp-deletion-results .dsh-projects__deletion-result[data-state='partial'] { border-inline-start: 0.5px solid var(--dsw-alias-state-error-primary); }
.dsp-deletion-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px 16px; flex-wrap: wrap; min-width: 0; }
.dsp-deletion-heading h4, .dsp-deletion-member h5 { margin: 0; font-weight: 500; overflow-wrap: anywhere; }
.dsp-deletion-identity, .dsp-deletion-note { color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.dsp-deletion-identity code { white-space: normal; overflow-wrap: anywhere; }
.dsp-deletion-results .dsp-deletion-stages { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; color: var(--dsw-alias-label-primary); }
.dsp-deletion-stages>li, .dsp-deletion-attachment-status { display: grid; grid-template-columns: minmax(0,1fr) minmax(110px,.8fr); gap: 8px 16px; padding: 8px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l3); min-width: 0; }
.dsp-deletion-details>summary>strong { font-weight: 500; color: var(--dsw-alias-label-primary); margin-inline-start: 12px; }
.dsp-deletion-details[open]>summary { margin-bottom: 8px; }
.dsp-deletion-details>ul { margin: 0; padding-inline-start: 16px; }
.dsp-deletion-details>summary, .dsp-deletion-details>ul { line-height: calc(22px + var(--dsh-content-font-delta, 0px)); }
.dsp-deletion-member { display: grid; gap: 8px; min-width: 0; }
.dsp-deletion-error { display: grid; gap: 4px; min-width: 0; }
.dsp-deletion-project-status { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-radius: 8px; background: var(--dsw-alias-bg-module-platform); }
.dsp-deletion-project>.dsp-deletion-results { margin: 0; padding-top: 16px; }
.dsp-deletion-confirmation.dsp-deletion-confirmation { display: grid; gap: 16px; max-width: 680px; min-width: 0; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.dsp-deletion-actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
@media (max-width: 620px) {
  .dsp-deletion-stages>li, .dsp-deletion-attachment-status { grid-template-columns: minmax(0,1fr); gap: 4px; }
  .dsp-deletion-actions { justify-content: flex-start; }
  .dsp-deletion-details>summary>strong { display: block; margin-inline-start: 0; }
}
`;
