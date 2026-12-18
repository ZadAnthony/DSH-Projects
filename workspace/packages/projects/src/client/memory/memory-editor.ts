import { projectCopy, type ProjectsTranslate } from '../ui/copy.ts'
import type { MemoryDraft, MemoryScope, MemoryType, MemoryWriteResult, ProjectMemory, SaveMemoryInput, StoredMemoryDraft, StoredMemoryScope, StoredMemorySource } from '../../memory/memory-types.ts'
import { memoryMutationFailure } from '../../memory/memory-types.ts'

export function emptyMemoryDraft(): MemoryDraft {
  return { title: '', summary: '', body: '', type: 'rule', nature: 'confirmed', scope: { kind: 'project' }, sources: [] }
}

/** Compare editable fields only; saved metadata is not a user draft. */
export function memoryDraftKey(draft: StoredMemoryDraft): string {
  return JSON.stringify([draft.title, draft.summary, draft.body, draft.type, draft.nature, draft.scope])
}

export function memoryEditInput(draft: StoredMemoryDraft, current?: ProjectMemory): SaveMemoryInput {
  return {
    ...draft, scope: scopeWithTargets(draft.scope.kind, scopeTargets(draft.scope)), sources: structuredClone(draft.sources),
    ...(current === undefined ? {} : { id: current.id, expectedRevision: current.revision }),
    ...(current?.generation === undefined ? {} : { expectedGeneration: current.generation }),
  }
}

export function memoryOutcome(result: MemoryWriteResult, copy: ProjectsTranslate = projectCopy()): string {
  switch (result.kind) {
    case 'saved': return copy("p5.memory.savedOutcome")
    case 'withdrawn': return copy("p5.memory.withdrawnOutcome")
    case 'conflict': return result.message
    case 'failed': return copy("p5.memory.saveFailed", { value: result.message })
    case 'partial': return [
      copy("p5.memory.partialSave"),
      result.operation === 'save' ? copy("p5.memory.bodyOutcome", { value: result.bodySaved ? copy("tool.card.result.saved") : copy("p3.memory.unsaved") })
        : copy("p5.memory.withdrawalBodyOutcome", { value: result.bodyRemoved ? copy("sessions.deletion.progress.removed") : copy("p5.memory.notDeleted") }),
      copy("p5.memory.indexOutcome", { value: result.indexSaved ? copy("p5.memory.synced") : copy("p5.memory.notSynced") }), result.message,
    ].join(' ')
  }
}

export function scopeTargets(scope: StoredMemoryScope): string {
  switch (scope.kind) {
    case 'project': return ''
    case 'session': return scope.sessionIds.join('\n')
    case 'file': return scope.paths.join('\n')
    case 'topic': return scope.topics.join('\n')
  }
}

/** Textareas retain incomplete lines while typing; the save boundary normalizes complete targets. */
export function scopeWithTargets(kind: MemoryScope['kind'], text: string, preserveDraft = false): MemoryScope {
  const lines = text.split(/\r?\n/)
  const targets = preserveDraft ? lines : lines.map(value => value.trim()).filter(Boolean)
  switch (kind) {
    case 'project': return { kind }
    case 'session': return { kind, sessionIds: targets }
    case 'file': return { kind, paths: targets }
    case 'topic': return { kind, topics: targets }
  }
}

export const memoryTypes: readonly MemoryType[] = ['rule', 'preference', 'background', 'fact', 'experience']

export function typeLabel(type: MemoryType, copy: ProjectsTranslate): string {
  return copy(`p3.memory.type.${type}`)
}

export function scopeLabel(scope: StoredMemoryScope, copy: ProjectsTranslate): string {
  return copy(`p3.memory.scope.${scope.kind}`)
}

export function natureLabel(nature: MemoryDraft['nature'], copy: ProjectsTranslate): string {
  return copy(`p3.memory.nature.${nature}`)
}

export function sourceTitle(source: StoredMemorySource, copy: ProjectsTranslate): string {
  return copy(`p3.memory.source.kind.${source.kind}`)
}

export function sourceLabel(source: StoredMemorySource, copy: ProjectsTranslate): string {
  switch (source.kind) {
    case 'native-event':
      return copy('p3.memory.source.locator.native', {
        sessionId: source.sessionId,
        hostSessionId: source.hostSessionId,
        eventType: source.eventType,
        eventSeq: source.eventSeq,
        body: source.body === undefined ? '' : ` · ${source.body.stream}${source.body.range === undefined ? '' : ` [${source.body.range.start}, ${source.body.range.end})`}`,
      })
    case 'communication-part':
      return copy('p3.memory.source.locator.communication', {
        hostSessionId: source.holder.hostSessionId,
        deliveryId: source.deliveryId,
        partId: source.partId,
        version: source.snapshotVersion,
      })
    case 'message':
      return copy('p3.memory.source.locator.message', { hostSessionId: source.hostSessionId, messageId: source.messageId })
    case 'tool':
      return copy('p3.memory.source.locator.tool', { hostSessionId: source.hostSessionId, toolCallId: source.toolCallId })
    case 'file':
      return copy('p3.memory.source.locator.file', { path: source.path, locator: source.locator === undefined ? '' : ` · ${source.locator}` })
    case 'settings':
      return copy('p3.memory.source.locator.settings', { changeId: source.changeId })
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Preserves the unknown outcome after transport removes the Error prototype. */
export function memoryErrorText(error: unknown, copy: ProjectsTranslate = projectCopy()): string {
  const failure = memoryMutationFailure(error)
  if (failure === undefined) return error instanceof Error ? error.message : String(error)
  const facts = failure.confirmed
  return [copy("p5.memory.saveUnconfirmed"),
    ...(facts.bodySaved ? [copy("p5.memory.bodySaveConfirmed")] : []),
    ...(facts.withdrawalSaved ? [copy("p5.memory.withdrawalSaveConfirmed")] : []),
    ...(facts.bodyRemoved ? [copy("p5.memory.bodyDeletionConfirmed")] : []),
    ...(facts.indexSaved ? [copy("p5.memory.indexSyncConfirmed")] : []),
  ].join(' ')
}
