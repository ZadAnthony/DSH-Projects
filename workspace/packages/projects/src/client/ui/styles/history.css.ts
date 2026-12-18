/** Chat history search form, result rows, versions, context thread, and reader meta. */
export const historyStyles = `
.dsh-projects__history-reading-meta { flex: none; min-width: 0; padding: 16px; }
.dsh-projects__history-reading-content { flex: 1; min-height: 4lh; min-width: 0; overflow: hidden; }
.dsh-projects__history-record-meta { display: flex; flex-direction: column; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.dsh-projects__history-record-meta > strong { font-size: var(--dsh-content-font-size, 14px); line-height: 22px; font-weight: 500; }
.dsh-projects__history-record-byline { display: flex; flex-wrap: wrap; gap: 4px 12px; min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-projects__history-record-notice { margin: 12px 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }
.dsh-projects__history-record-details { margin-top: 20px; padding-top: 12px; border-top: .5px solid var(--dsw-alias-border-l3); overflow-wrap: anywhere; }
.dsh-projects__history-record-details > summary { cursor: pointer; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 20px; }
.dsh-projects__history-record-details h3 { margin: 16px 0 8px; font-size: 13px; font-weight: 500; }
.dsh-projects__history-meta { overflow-wrap: anywhere; }
/* History summaries link to complete source bodies; unlinked text stays complete. */
.dsh-projects__history { container: projects-history / inline-size; }
.dsh-projects__history-form { display: grid; gap: 12px; min-width: 0; padding-bottom: 16px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
.dsh-projects__history-searchbar { display: flex; align-items: flex-end; gap: 8px; min-width: 0; }
.dsh-projects__history-keyword { flex: 1; min-width: 0; }
.dsh-projects__history-searchbar > button { flex: none; }
.dsh-projects__history-filters, .dsh-projects__history-date-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; min-width: 0; }
.dsh-projects__history-date-filters { min-width: 0; }
.dsh-projects__history-date-filters > summary, .dsh-projects__history-versions > summary, .dsh-projects__history-process > summary { cursor: pointer; color: var(--dsw-alias-label-secondary); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: 20px; }
.dsh-projects__history-date-fields { margin-top: 12px; }
.dsh-projects__history-results-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-projects__history-result-title { display: block; font-weight: 500; overflow-wrap: anywhere; }
.dsh-projects__history-result-row { padding-block: 12px; }
.dsh-projects__history-versions { padding: 4px 12px 10px; min-width: 0; }
.dsh-projects__history-versions > section { margin-top: 8px; }
.dsh-projects__history-context { display: grid; gap: 18px; min-width: 0; }
.dsh-projects__history-context-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; min-width: 0; }
.dsh-projects__history-context-heading { padding-bottom: 14px; border-bottom: .5px solid var(--dsw-alias-border-l3); }
.dsh-projects__history-context-heading h3 { margin: 0 0 6px; font-size: var(--dsh-content-font-size, 14px); line-height: 22px; font-weight: 500; overflow-wrap: anywhere; }
.dsh-projects__history-thread { display: grid; gap: 22px; min-width: 0; }
.dsh-projects__history-message { display: grid; gap: 8px; min-width: 0; padding: 4px 0; }
.dsh-projects__history-message--target { padding-inline-start: 12px; border-inline-start: 2px solid var(--dsw-alias-link); }
.dsh-projects__history-message-meta { display: flex; align-items: center; gap: 6px 10px; flex-wrap: wrap; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.dsh-projects__history-message-meta > span:first-child { color: var(--dsw-alias-label-primary); font-weight: 500; }
.dsh-projects__history-target-label { margin-inline-start: auto; color: var(--dsw-alias-link); }
.dsh-projects__history-chat-text { min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--dsh-content-font-size, 14px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); }
.dsh-projects__history-chat-text .markdown { white-space: normal; }
.dsh-projects__history-message--user > .dsh-projects__history-chat-text { padding: 12px 14px; background: var(--dsw-alias-interactive-bg-hover); border-radius: 10px; }
.dsh-projects__history-process { min-width: 0; border-top: .5px solid var(--dsw-alias-border-l3); padding-top: 12px; }
.dsh-projects__history-process article { min-width: 0; margin-top: 12px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 20px; }
.dsh-projects__history-process pre { margin: 6px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.dsh-projects__history mark { color: inherit; background: var(--dsw-alias-interactive-bg-hover); text-decoration: underline; text-underline-offset: 2px; }
.dsh-projects__history-form > .dsp-field > span { min-width: 0; max-width: 100%; }
@container projects-history (max-width: 575px) { .dsh-projects__history-form { grid-template-columns: minmax(0, 1fr); } }
@container projects-history (max-width: 400px) { .dsh-projects__history-date-fields { grid-template-columns: minmax(0, 1fr); } }
.dsh-projects__history-result-speaker { font-weight: 500; }
.dsh-projects__history-result-summary { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; overflow-wrap: anywhere; margin-top: 6px; }
.dsh-projects__history-result-summary--unlinked { display: block; -webkit-line-clamp: unset; overflow: visible; }
.dsh-projects__history-result-row--unlinked { display: grid; gap: 4px; min-width: 0; padding: 8px; }
@media (max-width: 699px) { .dsh-projects__history-form { grid-template-columns: minmax(0, 1fr); } }
`;
