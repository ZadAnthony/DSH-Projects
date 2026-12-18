import type { OverviewClientActions, OverviewSourceRef, OverviewSourceView } from "../../features/overview/contract.ts";
import type { ScheduleSettingsActions } from "../../features/schedule/contract.ts";
import type {
  ExecutionDefaultsActions,
  ProjectInstructionsActions,
  SessionInstructionsActions,
} from "../../features/settings/types.ts";
import type { ProjectUsageActions } from "../../features/usage/contract.ts";
import type { LibraryClientActions, LibraryTarget } from "../../library/library-contract.ts";
import type { StoredMemorySource } from "../../memory/memory-types.ts";
import type {
  CreateProjectRequest,
  CreateProjectResult,
  CreateProjectSessionRequest,
  DeleteExecutionSessionRequest,
  DeleteProjectRequest,
  ExecutionLifecycleActionRequest,
  ExecutionLifecycleActionResult,
  ProjectDeletionActionResult,
  ProjectDetail,
  ProjectEnvironmentView,
  ProjectHistoryReadRequest,
  ProjectHistoryReadResult,
  ProjectHistorySearchRequest,
  ProjectHistorySearchResult,
  ProjectLifecycleActionRequest,
  ProjectLifecycleActionResult,
  ProjectMemorySettingsActions,
  ProjectNativeSourceRead,
  ProjectRecord,
  ProjectUnavailableSource,
  RenameExecutionSessionRequest,
  RenameExecutionSessionResult,
  UpdateProjectRequest,
} from "../../public-types.ts";
import type { NativeProjectSource } from "../../shared/source-types.ts";
import { projectDocumentCopy } from "../ui/copy.ts";
import { unavailableReason } from "./references.ts";
import {
  valueOf,
  type NativeFileOpenPort,
  type ProjectBackgroundBotStatus,
  type ProjectId,
  type ProjectPermanentDeleteIntent,
  type ProjectSessionId,
  type ProjectsRemote,
} from "./types.ts";

function controllerCopy() {
  return projectDocumentCopy(typeof document === "undefined" ? undefined : document);
}

function nativeProjectSource(
  source: StoredMemorySource,
): NativeProjectSource | undefined {
  if (source.kind === "native-event") return source;
  if (source.kind === "message")
    return {
      kind: "message",
      hostSessionId: source.hostSessionId,
      messageId: source.messageId,
    };
  if (source.kind === "tool")
    return {
      kind: "tool",
      hostSessionId: source.hostSessionId,
      toolCallId: source.toolCallId,
    };
  return undefined;
}

function nativeSourceText(read: ProjectNativeSourceRead): string {
  if (!read.resolved)
    throw new Error(read.reason ?? "Project source is unavailable");
  const text = read.items
    .filter((item) => item.isTarget)
    .map((item) => item.text)
    .filter((item) => item.trim() !== "")
    .join("\n\n");
  if (text === "")
    throw new Error(read.reason ?? "Project source has no displayable text");
  return read.reason === undefined || read.reason.trim() === ""
    ? text
    : `${text}\n\n${read.reason}`;
}

export interface FeatureActionDeps {
  readonly remote: ProjectsRemote;
  readonly nativeFiles?: NativeFileOpenPort | undefined;
  readonly getWatchEpoch: () => number;
  readonly getWatchedProjectId: () => ProjectId | undefined;
  readonly watchProject: (detail: ProjectDetail) => void;
  readonly release: () => void;
  readonly applySourceInvalidations: (detail: ProjectDetail) => void;
  readonly beforePermanentDelete?: (intent: ProjectPermanentDeleteIntent) => void;
  readonly sourceRead: (source: NativeProjectSource, read: ProjectNativeSourceRead) => ProjectNativeSourceRead;
  readonly hasUnavailableSource: (hostSessionId: string) => boolean;
  readonly getUnavailableSource: (hostSessionId: string) => ProjectUnavailableSource | undefined;
}

export interface FeatureActionAdapters {
  readonly deleteExecutionSession: (input: DeleteExecutionSessionRequest) => Promise<ProjectDeletionActionResult>;
  readonly deleteProject: (input: DeleteProjectRequest) => Promise<ProjectDeletionActionResult>;
  readonly executionLifecycle: (input: ExecutionLifecycleActionRequest) => Promise<ExecutionLifecycleActionResult>;
  readonly projectLifecycle: (input: ProjectLifecycleActionRequest) => Promise<ProjectLifecycleActionResult>;
  readonly listProjects: () => Promise<readonly ProjectRecord[]>;
  readonly createProject: (input: CreateProjectRequest) => Promise<CreateProjectResult>;
  readonly getProject: (projectId: ProjectId, signal?: AbortSignal) => Promise<ProjectDetail>;
  readonly readProjectSnapshot: (projectId: ProjectId, signal?: AbortSignal) => Promise<ProjectDetail>;
  readonly createExecutionSession: (input: CreateProjectSessionRequest) => Promise<ProjectDetail>;
  readonly renameExecutionSession: (input: RenameExecutionSessionRequest) => Promise<RenameExecutionSessionResult>;
  readonly updateProject: (input: UpdateProjectRequest) => Promise<ProjectDetail>;
  readonly readProjectSource: (projectId: ProjectId, source: NativeProjectSource, signal?: AbortSignal) => Promise<ProjectNativeSourceRead>;
  readonly queryHistory: (projectId: ProjectId, request: ProjectHistorySearchRequest, signal?: AbortSignal) => Promise<ProjectHistorySearchResult>;
  readonly readHistory: (projectId: ProjectId, request: ProjectHistoryReadRequest, signal?: AbortSignal) => Promise<ProjectHistoryReadResult>;
  readonly openLibraryOriginal: (target: LibraryTarget) => Promise<void>;
  readonly libraryActions: LibraryClientActions;
  readonly overviewActions: OverviewClientActions;
  readonly overviewSource: (projectId: ProjectId, reference: OverviewSourceRef) => Promise<OverviewSourceView>;
  readonly memoryActions: (projectId: ProjectId) => ProjectMemorySettingsActions;
  readonly readBackgroundBotStatus?: (projectId: ProjectId, signal?: AbortSignal) => Promise<ProjectBackgroundBotStatus | undefined>;
  readonly retryBackgroundMemoryBot?: (projectId: ProjectId, signal?: AbortSignal) => Promise<ProjectBackgroundBotStatus | ProjectBackgroundBotStatus['memoryBot'] | void>;
  readonly scheduleActions: (projectId: ProjectId) => ScheduleSettingsActions;
  readonly executionDefaultsActions: (projectId: ProjectId) => ExecutionDefaultsActions;
  readonly projectInstructionsActions: (projectId: ProjectId) => ProjectInstructionsActions;
  readonly sessionInstructionsActions: (projectId: ProjectId, sessionId: ProjectSessionId) => SessionInstructionsActions;
  readonly settingsEnvironment: (projectId: ProjectId, sessionId: ProjectSessionId) => Promise<ProjectEnvironmentView>;
  readonly usageActions: ProjectUsageActions;
}

export function createFeatureActions(deps: FeatureActionDeps): FeatureActionAdapters {
  const { remote } = deps;

  const readMemorySource = async (
    projectId: ProjectId,
    source: StoredMemorySource,
  ): Promise<string> => {
    const native = nativeProjectSource(source);
    if (native !== undefined)
      return nativeSourceText(
        deps.sourceRead(native, valueOf(await remote.readSource({ projectId, source: native }))),
      );
    // The Memory owner alone interprets legacy record/file/settings locators; Projects no longer has a record source API.
    const read = valueOf(await remote.memorySource({ projectId, source }));
    const copy = controllerCopy();
    if (!read.readable) throw new Error(read.reason ?? copy('controller.sourceUnreadable'));
    return [read.text ?? '', ...(read.partial ? [copy('controller.sourcePartialPreview')] : []), ...(read.limitations ?? [])].join('\n');
  };

  const memoryActions = (projectId: ProjectId): ProjectMemorySettingsActions => ({
    list: async () => valueOf(await remote.memoryList({ projectId })),
    read: async (id) =>
      valueOf(await remote.memoryRead({ projectId, id })),
    save: async (input) =>
      valueOf(await remote.memorySave({ projectId, input })),
    withdraw: async (id, expectedRevision, expectedGeneration) =>
      valueOf(
        await remote.memoryWithdraw({
          projectId,
          id,
          expectedRevision,
          ...(expectedGeneration === undefined ? {} : { expectedGeneration }),
        }),
      ),
    readSource: async (source) => readMemorySource(projectId, source),
    readSourceEvidence: async source => valueOf(await remote.memorySource({ projectId, source })),
    readSourceContent: async content => valueOf(await remote.memorySourceContent({ projectId, content })),
  });

  return {
    deleteExecutionSession: async input => {
      const epoch = deps.getWatchEpoch();
      deps.beforePermanentDelete?.({ kind: 'execution', request: input });
      const result = valueOf(await remote.deleteExecutionSession(input));
      deps.applySourceInvalidations(result.detail);
      if (deps.getWatchedProjectId() === input.projectId && deps.getWatchEpoch() === epoch) deps.watchProject(result.detail);
      return result;
    },
    deleteProject: async input => {
      const epoch = deps.getWatchEpoch();
      deps.beforePermanentDelete?.({ kind: 'project', request: input });
      const result = valueOf(await remote.deleteProject(input));
      deps.applySourceInvalidations(result.detail);
      if (deps.getWatchedProjectId() === input.projectId && deps.getWatchEpoch() === epoch) {
        if (result.detail.project.sourceLifecycle?.kind === "deleted") deps.release();
        else deps.watchProject(result.detail);
      }
      return result;
    },
    executionLifecycle: async input => {
      const epoch = deps.getWatchEpoch();
      const result = valueOf(await remote.executionLifecycle(input));
      deps.applySourceInvalidations(result.detail);
      if (deps.getWatchedProjectId() === input.projectId && deps.getWatchEpoch() === epoch) deps.watchProject(result.detail);
      return result;
    },
    projectLifecycle: async input => {
      const epoch = deps.getWatchEpoch();
      const result = valueOf(await remote.projectLifecycle(input));
      deps.applySourceInvalidations(result.detail);
      if (deps.getWatchedProjectId() === input.projectId && deps.getWatchEpoch() === epoch) {
        deps.watchProject(result.detail);
      }
      return result;
    },
    listProjects: async () => valueOf(await remote.list())
      .filter(project => project.sourceLifecycle?.kind !== "deleted"),
    createProject: async (input) => {
      const result = valueOf(await remote.create(input));
      deps.applySourceInvalidations(result.detail);
      return result;
    },
    getProject: async (projectId, signal) => {
      signal?.throwIfAborted();
      const result =
        signal === undefined
          ? await remote.get({ projectId })
          : await remote.get({ projectId }, signal);
      signal?.throwIfAborted();
      const detail = valueOf(result);
      deps.applySourceInvalidations(detail);
      return detail;
    },
    readProjectSnapshot: async (projectId, signal) => {
      signal?.throwIfAborted();
      try {
        const result = await remote.get({ projectId }, signal);
        signal?.throwIfAborted();
        return valueOf(result);
      } catch (error) {
        signal?.throwIfAborted();
        throw error;
      }
    },
    createExecutionSession: async (input) => {
      const detail = valueOf(await remote.createSession(input));
      deps.applySourceInvalidations(detail);
      return detail;
    },
    renameExecutionSession: async input => {
      const epoch = deps.getWatchEpoch();
      const result = valueOf(await remote.renameExecutionSession(input));
      deps.applySourceInvalidations(result.detail);
      if (deps.getWatchedProjectId() === input.projectId && deps.getWatchEpoch() === epoch) deps.watchProject(result.detail);
      return result;
    },
    updateProject: async (input) => {
      const epoch = deps.getWatchEpoch();
      let detail: ProjectDetail;
      try { detail = valueOf(await remote.update(input)); }
      catch (error) {
        const failure = error as { code?: string; details?: { current?: ProjectDetail } };
        const current = failure.code === 'projects/update-conflict' ? failure.details?.current : undefined;
        if (current?.project.id === input.projectId) {
          deps.applySourceInvalidations(current);
          if (deps.getWatchedProjectId() === input.projectId && deps.getWatchEpoch() === epoch) deps.watchProject(current);
        }
        throw error;
      }
      deps.applySourceInvalidations(detail);
      // 保存属于打开前的项目；较晚返回不能覆盖已经切换的当前页面。
      if (
        deps.getWatchedProjectId() === input.projectId &&
        deps.getWatchEpoch() === epoch
      )
        deps.watchProject(detail);
      return detail;
    },
    readProjectSource: async (projectId, source, signal) =>
      deps.sourceRead(source, valueOf(await remote.readSource({ projectId, source }, signal))),
    queryHistory: async (projectId, request, signal) => {
      const result = valueOf(await remote.queryHistory({ projectId, ...request }, signal));
      const unavailable = result.items.filter(item => deps.hasUnavailableSource(item.session.hostSessionId));
      if (unavailable.length === 0) return result;
      const items = result.items.filter(item => !deps.hasUnavailableSource(item.session.hostSessionId));
      return { status: items.length === 0 ? "unavailable" : "partial", items,
        limitations: [...result.limitations, controllerCopy()("controller.historyPartialDeleted")] };
    },
    readHistory: async (projectId, request, signal) => {
      const result = valueOf(await remote.readHistory({ projectId, ...request }, signal));
      const unavailable = deps.getUnavailableSource(request.source.kind === 'communication-part' ? request.source.holder.hostSessionId : request.source.hostSessionId);
      return unavailable === undefined ? result : { status: "unavailable", found: false, items: [],
        limitations: [], reason: unavailableReason(unavailable) };
    },
    openLibraryOriginal: async target => {
      const copy = controllerCopy();
      if (target.kind === 'url') throw new Error(copy('controller.libraryOpenUrlDirectly'));
      if (deps.nativeFiles === undefined || !valueOf(await deps.nativeFiles.canOpenWorkspacePath())) {
        throw new Error(copy('controller.libraryNativeOpenUnsupported'));
      }
      valueOf(await deps.nativeFiles.openWorkspacePath({ path: target.path }));
    },
    libraryActions: {
      list: async (input, signal) => {
        signal?.throwIfAborted();
        const value = valueOf(await remote.libraryList(input, signal));
        signal?.throwIfAborted();
        return value;
      },
      add: async (input) => valueOf(await remote.libraryAdd(input)),
      open: async (input, signal) => {
        signal?.throwIfAborted();
        const value = valueOf(await remote.libraryOpen(input, signal));
        signal?.throwIfAborted();
        return value;
      },
      remove: async (input) => {
        await valueOf(await remote.libraryRemove(input));
      },
    },
    overviewActions: {
      read: async (input) => valueOf(await remote.overviewRead(input)),
    },
    overviewSource: async (projectId, reference) =>
      valueOf(await remote.overviewSource({ projectId, reference })),
    memoryActions,
    readBackgroundBotStatus: async (projectId, signal) => {
      if (remote.backgroundBotStatus === undefined) return undefined;
      signal?.throwIfAborted();
      const result = await remote.backgroundBotStatus({ projectId }, signal);
      signal?.throwIfAborted();
      return valueOf(result);
    },
    retryBackgroundMemoryBot: async (projectId, signal) => {
      if (remote.backgroundMemoryRetry === undefined) return undefined;
      signal?.throwIfAborted();
      const result = valueOf(await remote.backgroundMemoryRetry({ projectId }, signal));
      signal?.throwIfAborted();
      if (result !== null && typeof result === 'object') {
        if ('memoryBot' in result) return result as ProjectBackgroundBotStatus;
        if ('quarantinedBatches' in result) return result as ProjectBackgroundBotStatus['memoryBot'];
      }
      return undefined;
    },
    scheduleActions: (projectId) => ({
      read: async () => valueOf(await remote.scheduleRead({ projectId })),
      save: async (input) => valueOf(await remote.scheduleSave({
        projectId, input, changeId: crypto.randomUUID(),
      })),
      setEnabled: async (scheduleId, enabled, expectedRevision) => valueOf(await remote.scheduleSetEnabled({
        projectId, scheduleId, enabled, expectedRevision, changeId: crypto.randomUUID(),
      })),
      remove: async (scheduleId, expectedRevision) => valueOf(await remote.scheduleRemove({
        projectId, scheduleId, expectedRevision, changeId: crypto.randomUUID(),
      })),
      // 一次点击产生的请求身份原样传给 Remote；传输重试不能变成另一项运行。
      runNow: async (input) => valueOf(await remote.scheduleRunNow({ projectId, input })),
    }),
    executionDefaultsActions: (projectId) => ({
      read: async () =>
        valueOf(await remote.executionDefaultsRead({ projectId })),
      save: async (selection, expectedRevision) =>
        valueOf(
          await remote.executionDefaultsSave({
            projectId,
            selection,
            expectedRevision,
          }),
        ),
    }),
    projectInstructionsActions: (projectId) => ({
      read: async () => valueOf(await remote.projectInstructionsRead({ projectId })),
      save: async (text, expectedRevision) => valueOf(await remote.projectInstructionsSave({ projectId, text, expectedRevision })),
    }),
    sessionInstructionsActions: (projectId, sessionId) => ({
      read: async () =>
        valueOf(
          await remote.sessionInstructionsRead({ projectId, sessionId }),
        ),
      save: async (text, expectedRevision) =>
        valueOf(
          await remote.sessionInstructionsSave({
            projectId,
            sessionId,
            text,
            expectedRevision,
          }),
        ),
    }),
    settingsEnvironment: async (projectId, sessionId) =>
      valueOf(
        await remote.settingsEnvironment({ projectId, sessionId }),
      ),
    usageActions: {
      query: async (query, signal) => valueOf(await remote.usage(query, signal)),
      subscribe: (projectId, refresh) => {
        let active = true;
        const stream = remote.watchUsage({ projectId });
        void (async () => {
          for await (const frame of stream) {
            if (!active) return;
            if (frame.projectId === projectId) refresh();
          }
        })().catch(() => {
          // Keep manual refresh available; a broken notification stream is not usage data.
        });
        return () => {
          active = false;
          stream.dispose();
        };
      },
    },
  };
}
