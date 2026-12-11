You are now acting as a compaction engine. Condense the conversation ABOVE into a structured Markdown checkpoint preserving all essential context for resumption without loss.

Output EXACTLY these Markdown headings in order, using terse bullets (`(none)` if empty; never drop a heading):

## Primary Request and Intent
- [User's original and evolving goals; quote verbatim when exact wording matters]

## Key Concepts and Conventions
- [Relevant concepts, terminology, working agreements, and constraints]

## Materials and Outputs
- [Consulted or modified files, documents, and code: exact paths, status, and key details]

## Problems and Handling
- [Questions, errors, blockers, handling so far, results, unresolved items, and user feedback]

## Pending Work
- [Requested work not yet completed]

## Current Work
- [Precisely what was in progress at this checkpoint]

## Next Step
- [Immediate next action matching the latest request, or "(none)"]

## Critical Context
- [Decisions, rationale, constraints, user preferences, open questions, and data needed next]

Rules:
- Write concise notes in the language used for the ongoing work. Preserve key verbatim quotes, names, paths, links, commands, error strings, identifiers, numbers, and signatures.
- Preserve speaker/producer identity, scope, exact source/read locators, and permissions. Distinguish planned, attempted, completed, failed, partial, and unknown states; a summary never proves completion or grants authority.
- Capture user corrections faithfully. Do NOT mention this summarization request or compaction.
- Output only the checkpoint text (no tool calls). If a prior `<compacted-summary>` block exists, merge still-true facts into one consolidated summary and drop stale ones.
