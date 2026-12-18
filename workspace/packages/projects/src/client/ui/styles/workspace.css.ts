/** Project workspace shell, header, split conversations, execution selector, and side drawer. */
export const workspaceStyles = `
.dsh-projects__project-head { align-items: flex-start; justify-content: space-between; gap: 8px; min-height: 76px; padding: 10px 28px 0 20px; padding-inline-start: max(20px, var(--dsh-frame-leading-clearance, 0px)); }
.dsh-projects__project-ident { display: flex; flex: 1; align-items: center; gap: 8px; min-width: 0; min-height: 28px; }
.dsh-projects__project-title { flex: 1; margin: 0; font-size: inherit; line-height: calc(20px + var(--dsh-content-font-delta, 0px)); font-weight: 500; }
.dsh-projects__project-actions, .dsh-projects__operation-result { display: flex; align-items: center; gap: 8px; }
.projects-ui__icon-action.dsh-projects__overview-trigger[aria-expanded="true"]:not(:disabled) { background: var(--dsw-alias-button-ghost-active-fill); color: var(--dsw-alias-label-primary); }
.projects-ui__icon-action.dsh-projects__overview-trigger[aria-expanded="true"]:hover:not(:disabled) { background: var(--dsw-alias-button-ghost-active-hover); }
.projects-ui__icon-action.dsh-projects__overview-trigger[aria-expanded="true"]:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.dsh-projects__overview-icon { transform: scaleX(-1); }
.dsh-projects__workspace, .dsh-projects__conversations { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; min-height: 0; overflow: hidden; }
.dsh-projects__workspace { position: relative; isolation: isolate; flex: 1; grid-template-rows: auto minmax(0, 1fr); }
.dsh-projects__workspace[data-overview='inline'] { grid-template-columns: minmax(0, 1fr) var(--dsh-projects-overview-width, 360px); }
.dsh-projects__workspace[data-overview='stacked'] { grid-template-rows: auto minmax(max(320px, 16lh), 1fr) minmax(max(200px, 10lh), 45%); overflow-y: auto; overscroll-behavior-y: contain; }
.dsh-projects__conversations { grid-column: 1; grid-row: 2; }
.dsh-projects__workspace[data-layout='split'] .dsh-projects__conversations { grid-template-columns: minmax(680px, 1fr) minmax(480px, 560px); gap: 24px; }
.dsh-projects__conversation-seat, .dsh-projects__overview-body { flex: 1; min-width: 0; overflow: hidden; }
.dsh-projects__conversation-heading.dsh-projects__conversation-heading { display: flex; flex: none; align-items: center; flex-wrap: nowrap; gap: 8px; min-height: 44px; padding: 8px 16px; }
.dsh-projects__conversation-heading > .dsh-projects__conversation-role { flex: none; align-self: flex-start; margin-top: 5px; padding: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-projects__execution-controls { display: flex; flex: 0 1 auto; align-items: center; gap: 4px; min-width: 0; max-width: 100%; }
.dsh-projects__session-options { flex: none; }
.dsh-projects__execution-selector { flex: 0 1 auto; min-width: 0; max-width: 440px; }
.dsh-projects__execution-trigger.dsh-projects__execution-trigger { justify-content: flex-start; min-width: 0; max-width: 100%; min-height: 28px; height: auto; padding: 4px 8px; font-size: var(--dsh-content-font-size, 14px); line-height: calc(20px + var(--dsh-content-font-delta, 0px)); font-weight: 400; text-align: left; }
.dsh-projects__execution-trigger[aria-expanded='true']:not(:disabled) { background: var(--dsw-alias-button-ghost-active-fill); }
.dsh-projects__execution-current-name { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-projects__execution-trigger > svg { flex: none; }
.dsh-projects__execution-menu.dsh-projects__execution-menu { width: min(440px, calc(100vw - 32px)); max-height: min(480px, calc(100dvh - 96px)); overflow-y: auto; }
.dsh-projects__execution-menu [role='menuitem'] > span { white-space: normal; overflow-wrap: anywhere; }
.dsh-projects__execution-directory { flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 16px; overscroll-behavior: contain; }
.dsh-projects__conversation-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; grid-column: 1; grid-row: 1; min-width: 0; padding: 8px 16px; }
.dsh-projects__conversation-tabs { flex: none; min-width: 0; max-width: 100%; }
.dsh-projects__conversation-tab-list, .dsh-projects__conversation-focus-actions { width: fit-content; min-width: 240px; max-width: 100%; }
.dsh-projects__conversation-focus-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: center; gap: 0; padding: 4px; border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-module-platform); }
.dsh-projects__conversation-focus-actions > button { height: 34px; padding: 0 12px; border-radius: var(--dsw-radius-md); font-size: 14px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
.dsh-projects__conversation-focus-actions > button[aria-pressed='true'] { color: var(--dsw-alias-label-primary); font-weight: 600; background: var(--dsw-alias-bg-layer-3); box-shadow: inset 0 0 0 .5px var(--dsw-alias-border-l3); }
.dsh-projects__overview-panel { position: relative; flex: none; width: var(--dsh-projects-overview-width, 360px); max-width: 100%; min-width: 0; overflow: hidden; border-left: 0.5px solid var(--dsw-alias-border-l4); background: var(--dsw-alias-bg-layer-1); }
.dsh-projects__overview-panel[data-mode='inline'] { grid-column: 2; grid-row: 1 / -1; }
.dsh-projects__overview-panel[data-mode='stacked'] { grid-column: 1; grid-row: 3; width: 100%; border-left: 0; border-top: 0.5px solid var(--dsw-alias-border-l4); }
.dsh-projects__overview-resizer { position: absolute; inset-block: 0; left: 0; z-index: 1; width: 8px; cursor: col-resize; touch-action: none; user-select: none; }
.dsh-projects__overview-resizer::before { content: ''; position: absolute; inset-block: 0; left: 0; width: 1px; background: transparent; }
.dsh-projects__overview-resizer::after { content: ''; position: absolute; top: 50%; left: 3px; width: 2px; height: 32px; margin-top: -16px; border-radius: 2px; background: var(--dsw-alias-border-l3); }
.dsh-projects__overview-resizer:hover::before, .dsh-projects__overview-resizer:focus-visible::before, .dsh-projects__overview-resizer[data-dragging='true']::before,
.dsh-projects__overview-resizer:hover::after, .dsh-projects__overview-resizer:focus-visible::after, .dsh-projects__overview-resizer[data-dragging='true']::after { background: var(--dsw-alias-state-business-primary); }
.dsh-projects__overview-resizer:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -2px; }
.dsh-projects__overview-resizer[aria-disabled='true'] { cursor: default; }
.dsh-projects__overview-head { min-height: 44px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
.dsh-projects__overview-head h2, .dsh-projects__side-title { flex: 1; min-width: 0; margin: 0; font-size: inherit; font-weight: 500; overflow-wrap: anywhere; }
.dsh-projects__side-tabs { align-items: center; padding: 8px 12px; }
.dsh-projects__side-tabs > * { min-width: 0; max-width: 100%; }
.dsh-projects__side-body { flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 16px; overscroll-behavior: contain; }
.dsh-projects__side-body--flush, .dsh-projects__side-body--reader { display: flex; flex-direction: column; overflow: hidden; padding: 0; }
.dsh-projects__side-body--flush > *, .dsh-projects__side-body--reader > * { min-height: 0; }
.dsh-projects__side-body--history-reader { display: flex; flex-direction: column; overflow: auto; padding: 0; }
.dsh-projects__overview-head, .dsh-projects__side-head { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 16px; }
.dsh-projects__eyebrow { margin: 0 0 4px; color: var(--dsw-alias-label-secondary); }
.dsh-projects__field { min-width: 0; color: var(--dsw-alias-label-primary); }
.dsh-projects__readonly { flex: none; margin: 0; padding: 8px 16px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-module-platform); border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
.dsh-projects__readonly > p { margin: 8px 0 0; }
.dsh-projects__project-main, .dsh-projects__session-chat { flex: 1 1 0; min-width: 0; overflow: hidden; }
.dsh-projects__overview-block { margin-bottom: 16px; min-width: 0; }
.dsh-projects__overview-block:last-child { margin-bottom: 0; }
.dsh-projects__overview-value { margin: 0; }
.dsh-projects__record { min-width: 0; overflow-wrap: anywhere; }
.dsh-projects__source-item + .dsh-projects__source-item { margin-top: 16px; }
.dsh-projects__session-list { display: grid; gap: 2px; margin-top: 16px; }
.dsh-projects__form { display: grid; gap: 16px; min-width: 0; margin: 16px 0; }
.dsh-projects__session-head { display: flex; flex-direction: column; align-items: stretch; gap: 8px; margin-bottom: 16px; }
.dsh-projects__session-actions { justify-content: space-between; }
.dsh-projects__form-actions { padding-top: 8px; }
.dsh-projects__session-name { display: block; font-weight: 500; overflow-wrap: anywhere; }
/* Reading return context remains shared by both existing reader chains. */
.dsh-projects__reading-context { justify-content: space-between; padding: 8px 16px; background: var(--dsw-alias-bg-layer-1); border-bottom: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-label-secondary); }
.dsh-projects__reading-context > span { min-width: 0; overflow-wrap: anywhere; }
.dsh-projects__source-location { margin-top: 12px; }
.dsh-projects__source-text { margin: 12px 0; }
`;
