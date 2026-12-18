/** Stock domain shells, native readers, plan aside, tool cards, and communication cards. */
export const stockStyles = `
.dsh-projects-domain-shell { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.dsh-projects-domain-mount { flex: 1; min-height: 0; }
.dsh-projects-native-domain { position: relative; display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
.dsh-projects-native-reader, .dsh-projects-subagent-domain { display: flex; flex: 1; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
.dsh-projects-reader-navigation { display: flex; flex-shrink: 0; align-items: center; }
.projects-ui__submission-custom { white-space: pre-wrap; }
.projects-ui__native-actions { display: flex; flex: none; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; padding: 4px 16px; }
.projects-ui__preset-seat { display: flex; flex: none; align-items: center; justify-content: center; min-width: 0; padding: 8px 0; }
.projects-ui__native-actions:empty, .projects-ui__preset-seat:empty { display: none; }
/* Stock-owned non-modal reader shells retain their existing native-domain geometry. */
.projects-ui__stock-aside { position: absolute; inset: 0 0 0 auto; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; border-left: .5px solid var(--dsw-alias-border-l4); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family); font-size: var(--dsh-content-font-size, 14px); line-height: calc(22px + var(--dsh-content-font-delta, 0px)); }
.projects-ui__stock-aside[hidden] { display: none; }
.projects-ui__stock-aside--recorded { width: min(900px, 96%); z-index: 21; }
.projects-ui__stock-aside--child { width: min(720px, 92%); z-index: 20; }
.projects-ui__stock-head { box-sizing: border-box; display: flex; flex: none; align-items: center; justify-content: space-between; gap: 8px; min-height: 44px; padding: 8px; border-bottom: .5px solid var(--dsw-alias-border-l3); }
.projects-ui__stock-title { display: block; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.projects-ui__stock-pane, .projects-ui__stock-pane-body { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
.projects-ui__stock-pane { height: 100%; }
.projects-ui__stock-pane-body[hidden] { display: none; }
.projects-ui__stock-pane-body--pending { visibility: hidden; }
.projects-ui__stock-readonly { flex: none; margin: 0; padding: 8px 16px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.projects-ui__stock-plan { inset: 8px 8px 8px auto; box-sizing: border-box; width: min(620px, 95%); z-index: 30; border: .5px solid var(--dsw-alias-border-l4); border-radius: 12px; box-shadow: var(--dsw-elevation-prominent); }
.projects-ui__stock-plan-content { flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 16px; overflow-wrap: anywhere; overscroll-behavior: contain; --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2); }
/* The same thin card is installed for panel and independent tool-view consumers. */
.projects-ui__tool-card { margin: 4px 0 4px 4px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 16px; background: var(--dsw-alias-markdown-code-block); }
.projects-ui__tool-card-header { height: auto; min-height: 28px; gap: 8px; padding: 4px 12px; overflow: visible; }
.projects-ui__tool-card-leading { width: 28px; height: 28px; margin-right: 0; }
.projects-ui__tool-card .projects-ui__tool-card-leading svg:not([data-state]) { width: 16px; height: 16px; }
.projects-ui__tool-card-title { flex: 0 1 auto; min-width: 0; color: var(--dsw-alias-label-secondary); font-weight: 500; overflow-wrap: anywhere; }
.projects-ui__tool-card-body { display: grid; gap: 12px; min-width: 0; max-height: 260px; padding: 12px 16px; overflow: auto; }
.projects-ui__tool-card-persistent { display: grid; gap: 8px; }
.projects-ui__tool-card-persistent, .projects-ui__tool-card-actions { min-width: 0; padding: 8px 16px; }
.projects-ui__tool-card-persistent:empty, .projects-ui__tool-card-actions:empty { display: none; }
.projects-ui__tool-card-exception { display: grid; gap: 4px; color: var(--dsw-alias-state-warn-primary); }
.projects-ui__tool-card-section { grid-template-columns: minmax(0, 1fr); }
.projects-ui__tool-card-section, .projects-ui__tool-card-payload, .projects-ui__tool-card-raw { min-width: 0; max-height: none; overflow: visible; }
.dsh-projects-tool-card__body:not(.projects-ui__tool-card-raw) { min-width: 0; max-height: 240px; overflow: auto; }
.projects-ui__tool-card-section-label, .dsh-projects-communication__content h4 { font: inherit; font-weight: 500; }
.projects-ui__tool-card-raw, .dsh-projects-communication__text { margin: 0; font-family: var(--ds-font-family-code); font-size: inherit; line-height: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
.dsh-projects-communication__link { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; max-width: 100%; }
.dsh-projects-communication__part { display: grid; gap: 8px; min-width: 0; padding-left: 12px; border-left: 0.5px solid var(--dsw-alias-border-l3); }
.dsh-projects-communication__factGrid > p { flex: 1 1 208px; min-width: 0; }
.dsh-projects-communication__attachment { display: grid; justify-items: start; gap: 4px; min-width: 0; }
.dsh-projects-communication__imageLink { display: block; width: fit-content; max-width: 100%; }
.dsh-projects-communication__image { display: block; max-width: 100%; max-height: 360px; object-fit: contain; }
.dsh-projects-communication__link > button, .dsh-projects-communication__attachment > button { height: auto; min-height: 28px; max-width: 100%; white-space: normal; overflow-wrap: anywhere; padding-block: 4px; text-align: start; }
`;
