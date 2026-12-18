/** Library panel, file entries, add/search controls, and document reader. */
export const libraryStyles = `
/* Library and conversation files share geometry while retaining separate readers. */
.projects-library { gap: 16px; padding: 16px; overflow: auto; container-type: inline-size; }
.projects-library-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.projects-library-search, .projects-library-source code { flex: 1 1 160px; min-width: 0; }
.projects-library-count { display: inline-flex; align-items: center; gap: 4px; }
.projects-library-directory small { margin-inline-start: auto; }
.projects-library-directory-name, .projects-library code:not(:where(.projects-library-document *)), .projects-library-reader code:not(:where(.projects-library-document *)) { min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.projects-library-document { min-width: 0; }
.projects-library-viewmode { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.projects-library-location-control { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; min-width: 0; }
.projects-library-location-input { flex: 1 1 160px; min-width: 0; }
.projects-library-add { gap: 12px; align-items: end; padding-top: 16px; }
.projects-library-add > .projects-ui__field > span { min-width: 0; width: 100%; max-width: 100%; }
.projects-library-entries { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; }
.projects-library-entries[hidden] { display: none; }
.projects-library-entries > li { display: flex; align-items: center; gap: 4px; min-width: 0; }
.projects-library-entry.projects-ui__list-row { flex: 1; width: auto; min-width: 0; min-height: 48px; gap: 8px; border-radius: 12px; }
.projects-library-entry .projects-ui__list-row-icon { width: 20px; height: 20px; border: 0; border-radius: 0; background: transparent; color: var(--dsw-alias-label-tertiary); }
.projects-library-entry-copy strong, .projects-library-entry-copy small, .projects-library-entry-description { display: block; white-space: normal; overflow-wrap: anywhere; }
.projects-library-chevron { color: var(--dsw-alias-label-tertiary); }
.projects-library-reader { overflow: auto; }
.projects-library-readingheader { flex-direction: column; gap: 12px; padding: 16px; }
.projects-library-back { align-self: flex-start; min-width: 0; max-width: 100%; height: auto; min-height: 28px; padding-block: 4px; white-space: normal; overflow-wrap: anywhere; }
.projects-library-readingbody { box-sizing: content-box; flex: 1; min-width: 0; min-height: 4lh; overflow: auto; padding: 24px; scroll-behavior: auto; overflow-anchor: none; }
.projects-library-readingbody:focus-visible, .projects-library-directory:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -2px; }
.projects-library-body { margin: 0; padding: 0; font: inherit; tab-size: 2; }
.projects-library-readingdetails, .projects-library-sources { margin-top: 24px; }
.projects-library-directory-preview { list-style: none; padding: 0; margin: 0; }
.projects-library-directory-preview li { display: flex; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l3); overflow-wrap: anywhere; }
.projects-library-download, .projects-library-readreference { display: grid; justify-items: start; gap: 12px; padding: 12px 0 24px; }
.projects-library-readingfooter { flex: none; padding: 12px 16px; border-top: 0.5px solid var(--dsw-alias-border-l3); }
.projects-library-readingfooter > .dsh-projects__reader-footer { min-width: 0; max-width: 100%; }
.projects-library-readingfooter button { min-width: 0; max-width: 100%; height: auto; min-height: 28px; padding-block: 4px; white-space: normal; overflow-wrap: anywhere; }
@container (max-width: 320px) { .projects-library-add { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 560px) { .projects-library-readingbody { padding: 16px; } }
`;
