import React, { type ReactNode } from 'react'
import { DiscardConfirmModal, ErrorState, Feedback, projectCopy, type ProjectsTranslate } from '../ui/index.ts'
import type { RegisterSettingsDraftGuard } from '../settings-drafts.ts'
import type { ProjectMemorySettingsActions } from '../../public-types.ts'
import type { ProjectBackgroundBotStatus } from '../controller/types.ts'
import { useMemoryController } from './useMemoryController.ts'
import { MemoryBotDiagnostics } from './MemoryBotDiagnostics.tsx'
import { MemoryDirectoryList } from './MemoryDirectoryList.tsx'
import { MemoryDetailEditor } from './MemoryDetailEditor.tsx'

export interface MemorySettingsProps {
  projectId: string
  actions: ProjectMemorySettingsActions
  /** Same category and directory; the requirements keep their own save action. */
  requirements?: ReactNode
  registerUnsavedGuard?: RegisterSettingsDraftGuard
  beforeNavigate?: () => boolean
  requestNavigate?: (continuation: () => void) => void
  scopeOptions?: { session: readonly { id: string; label: string }[] }
  translate?: ProjectsTranslate
  /** Optional initial UI destination supplied by a memory notice. */
  initialMemoryId?: string
  readBackgroundBotStatus?: (
    projectId: string,
    signal?: AbortSignal,
  ) => Promise<ProjectBackgroundBotStatus | undefined>
  retryBackgroundMemoryBot?: (
    projectId: string,
    signal?: AbortSignal,
  ) => Promise<ProjectBackgroundBotStatus | ProjectBackgroundBotStatus['memoryBot'] | void>
  memoryWatchDisconnected?: boolean
}

export function MemorySettings(props: MemorySettingsProps): ReactNode {
  return <MemorySettingsProject key={props.projectId} {...props} />
}

function MemorySettingsProject({
  projectId,
  actions,
  scopeOptions,
  requirements,
  registerUnsavedGuard,
  beforeNavigate,
  requestNavigate,
  translate,
  initialMemoryId,
  readBackgroundBotStatus,
  retryBackgroundMemoryBot,
  memoryWatchDisconnected,
}: MemorySettingsProps): ReactNode {
  const copy = projectCopy(translate)
  const controller = useMemoryController({
    projectId,
    actions,
    registerUnsavedGuard,
    beforeNavigate,
    requestNavigate,
    initialMemoryId,
    copy,
  })
  const { layout } = controller

  return (
    <section
      ref={layout.root}
      className="projects-memory dsp-theme"
      data-memory-pane={controller.pane}
      aria-label={copy('p3.memory.label')}
      aria-busy={controller.busy || controller.listBusy}
    >
      <DiscardConfirmModal
        open={controller.pendingNavigation !== undefined}
        title={copy('p3.memory.unsaved.title')}
        description={copy('p3.memory.unsaved.description')}
        cancelLabel={copy('p3.memory.cancel')}
        confirmLabel={copy('p3.memory.unsaved.discard')}
        onCancel={controller.cancelPendingNavigation}
        onConfirm={controller.confirmNavigation}
      />

      {controller.feedback !== undefined && (
        <Feedback
          key={controller.feedback.id}
          text={controller.feedback.text}
          tone="success"
          onDone={controller.clearFeedback}
        />
      )}

      {controller.notice && (
        <p role="status" className="projects-ui__field-status projects-memory-notice">
          {controller.notice}
        </p>
      )}

      {controller.snapshot !== undefined && !controller.snapshot.indexSynchronized && (
        <p className="projects-ui__field-status" role="status">
          {copy('p3.memory.indexUnsynchronized')}
        </p>
      )}

      {controller.snapshot?.issues.map((issue, index) => (
        <ErrorState
          inline
          key={index}
          title={copy('p3.memory.readIssues')}
          diagnostic={{ label: copy('p5.panel.errorDetails'), content: issue.message }}
        />
      ))}

      {(readBackgroundBotStatus !== undefined || memoryWatchDisconnected === true) && (
        <MemoryBotDiagnostics
          projectId={projectId}
          readBackgroundBotStatus={readBackgroundBotStatus}
          retryBackgroundMemoryBot={retryBackgroundMemoryBot}
          memoryWatchDisconnected={memoryWatchDisconnected}
          translate={copy}
        />
      )}

      <div className="projects-memory-layout">
        <MemoryDirectoryList
          copy={copy}
          listInvokerRef={layout.listInvoker}
          addEntryRef={layout.addEntry}
          query={controller.query}
          onQueryChange={controller.setQuery}
          filter={controller.filter}
          onFilterChange={controller.setFilter}
          snapshot={controller.snapshot}
          visibleEntries={controller.visibleEntries}
          isEmpty={controller.isEmpty}
          busy={controller.busy}
          listBusy={controller.listBusy}
          listError={controller.listError}
          editing={controller.editing}
          selection={controller.selection}
          selectedMemoryId={controller.selectedMemoryId}
          hasRequirements={requirements !== undefined}
          hasDestination={controller.hasDestination}
          destinationTitle={controller.destinationTitle}
          onAddMemory={controller.addMemory}
          onRefresh={() => { void controller.refresh() }}
          onResumeDetail={() => controller.setPane('detail')}
          onOpenRequirements={controller.openRequirements}
          onOpenMemory={controller.openMemory}
        />

        <MemoryDetailEditor
          copy={copy}
          editorRef={layout.editor}
          scopeTargetsFieldRef={layout.scopeTargetsField}
          editorBodyRef={layout.editorBody}
          editEntryRef={layout.editEntry}
          readingTitleRef={layout.readingTitle}
          sourceEvidenceRef={layout.sourceEvidence}
          selection={controller.selection}
          requirements={requirements}
          selectedMemoryId={controller.selectedMemoryId}
          current={controller.current}
          draft={controller.draft}
          previousSources={controller.previousSources}
          bodyRead={controller.bodyRead}
          sourceRead={controller.sourceRead}
          editing={controller.editing}
          busy={controller.busy}
          draftDirty={controller.draftDirty}
          writeUnconfirmed={controller.writeUnconfirmed}
          scopeTargetsError={controller.scopeTargetsError}
          onScopeTargetsErrorChange={controller.setScopeTargetsError}
          scopeOptions={scopeOptions}
          canReadSource={actions.readSourceEvidence !== undefined || actions.readSource !== undefined}
          readSourceContent={actions.readSourceContent}
          onBackToList={() => controller.setPane('list')}
          onRetryBody={id => controller.navigate(() => { void controller.read(id) })}
          onStartEdit={controller.startEdit}
          onSave={event => { void controller.save(event) }}
          onCancelEdit={controller.cancelEditor}
          onPatch={controller.patch}
          onReadSource={source => { void controller.readSource(source) }}
          onReload={id => controller.navigate(() => { void controller.read(id) })}
          onWithdraw={() => controller.navigate(() => { void controller.withdraw() })}
        />
      </div>
    </section>
  )
}
