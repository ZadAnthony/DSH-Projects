import type {
  CreateProjectRequest,
  CreateProjectResult,
  CreateProjectSessionRequest,
  DeleteExecutionSessionRequest,
  DeleteProjectRequest,
  ExecutionLifecycleActionRequest,
  ExecutionLifecycleActionResult,
  GetProjectRequest,
  ProjectCommunicationFile,
  ProjectCommunicationNavigation,
  ProjectCommunicationRead,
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
  ProjectMemorySourceContentPage,
  ProjectMemorySourceView,
  ProjectNativeSourceRead,
  ProjectNavigationTarget,
  ProjectRecord,
  ProjectScheduleEnabledRequest,
  ProjectScheduleReadRequest,
  ProjectScheduleRemoveRequest,
  ProjectScheduleRunNowRequest,
  ProjectScheduleSaveRequest,
  ProjectSessionRecord,
  ProjectSummary,
  ReadMemorySourceContentRequest,
  ReadProjectCommunicationRequest,
  RenameExecutionSessionRequest,
  RenameExecutionSessionResult,
  ResolveProjectCommunicationFileRequest,
  ResolveProjectCommunicationNavigationRequest,
  UpdateProjectRequest,
} from "../../public-types.ts";
import type {
  RemoteResult,
  RemoteStreamHandle,
} from "@deepseek-ai/dsh-typert-protocol";
import type {
  SessionReference,
  SessionRetainOptions,
} from "@deepseek-ai/dsh-api-session-controller/client";
import type { HostObservable } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";

import type {
  OverviewClientActions,
  OverviewSourceRef,
  OverviewSourceView,
  OverviewView,
} from "../../features/overview/contract.ts";
import type {
  ManualRunAdmissionResult,
  ScheduleSettingsActions,
  ScheduleSnapshot,
  ScheduleWriteResult,
} from "../../features/schedule/contract.ts";
import type {
  ExecutionDefaults,
  ExecutionDefaultsActions,
  ExecutionDefaultsView,
  ModelCatalog,
  ModelSelection,
  ProjectInstructions,
  ProjectInstructionsActions,
  SessionInstructions,
  SessionInstructionsActions,
  SettingsWriteResult,
} from "../../features/settings/types.ts";
import type {
  ProjectUsageActions,
  ProjectUsageQuery,
  ProjectUsageResult,
} from "../../features/usage/contract.ts";
import type {
  LibraryAddRequest,
  LibraryClientActions,
  LibraryEntry,
  LibraryEntryRequest,
  LibraryListRequest,
  LibraryListing,
  LibraryOpenRequest,
  LibraryOpenResult,
  LibraryTarget,
} from "../../library/library-contract.ts";
import type {
  MemorySnapshot,
  MemoryWriteResult,
  ProjectMemory,
  ProjectMemoryNotice,
  SaveMemoryInput,
  StoredMemorySource,
} from "../../memory/memory-types.ts";
import type { NativeProjectSource } from "../../shared/source-types.ts";
import type {
  ProjectConversationFileRequest,
  ReadConversationFile,
} from "../workflow-navigation.ts";

declare module "@deepseek-ai/dsh-api-session-controller/client" {
  interface SessionReferenceSourceMap {
    /** Projects main-panel conversations retained while their project is open. */
    projectsPanel: unknown;
  }
}

export type ProjectId = ProjectRecord["id"];
export type ProjectSessionId = ProjectSessionRecord["id"];

export interface ProjectWatchInterruption {
  readonly projectId: ProjectId;
  readonly message?: string;
}

export interface ProjectBackgroundBotStatus {
  readonly projectId: string;
  readonly memoryBot: {
    readonly lastStatus?: 'completed' | 'partial' | 'failed' | 'interrupted';
    readonly lastError?: string;
    readonly pendingBatchCount: number;
    readonly quarantinedBatches: readonly {
      readonly batchId: string;
      readonly kind: 'ordinary' | 'explicit';
      readonly quarantinedAt: string;
      readonly failures: number;
      readonly error?: string;
    }[];
  };
  readonly sessionManager: {
    readonly lastOutcome?: 'decided' | 'failed' | 'cancelled';
    readonly lastAction?: string;
    readonly lastError?: string;
    readonly updatedAt?: number;
  };
}

interface ReadMemoryRequest {
  readonly projectId: ProjectId;
  readonly id: string;
}
interface SaveMemoryRequest {
  readonly projectId: ProjectId;
  readonly input: SaveMemoryInput;
}
interface WithdrawMemoryRequest extends ReadMemoryRequest {
  readonly expectedRevision: number;
}
/** Memory accepts legacy record locators only to make historical sources readable. */
interface ReadMemorySourceRequest {
  readonly projectId: ProjectId;
  readonly source: StoredMemorySource;
}

/** The narrow Projects Remote face used by the public panel. */
export interface ProjectsRemote {
  readCommunication(input: ReadProjectCommunicationRequest, signal?: AbortSignal): Promise<RemoteResult<ProjectCommunicationRead>>;
  resolveCommunicationNavigation(input: ResolveProjectCommunicationNavigationRequest, signal?: AbortSignal): Promise<RemoteResult<ProjectCommunicationNavigation>>;
  resolveCommunicationFile(input: ResolveProjectCommunicationFileRequest, signal?: AbortSignal): Promise<RemoteResult<ProjectCommunicationFile>>;
  renameExecutionSession(input: RenameExecutionSessionRequest): Promise<RemoteResult<RenameExecutionSessionResult>>;
  deleteExecutionSession(input: DeleteExecutionSessionRequest): Promise<RemoteResult<ProjectDeletionActionResult>>;
  deleteProject(input: DeleteProjectRequest): Promise<RemoteResult<ProjectDeletionActionResult>>;
  scheduleRead(input: ProjectScheduleReadRequest, signal?: AbortSignal): Promise<RemoteResult<ScheduleSnapshot>>;
  scheduleSave(input: ProjectScheduleSaveRequest, signal?: AbortSignal): Promise<RemoteResult<ScheduleWriteResult>>;
  scheduleSetEnabled(input: ProjectScheduleEnabledRequest, signal?: AbortSignal): Promise<RemoteResult<ScheduleWriteResult>>;
  scheduleRemove(input: ProjectScheduleRemoveRequest, signal?: AbortSignal): Promise<RemoteResult<ScheduleWriteResult>>;
  scheduleRunNow(input: ProjectScheduleRunNowRequest, signal?: AbortSignal): Promise<RemoteResult<ManualRunAdmissionResult>>;
  executionLifecycle(input: ExecutionLifecycleActionRequest): Promise<RemoteResult<ExecutionLifecycleActionResult>>;
  projectLifecycle(input: ProjectLifecycleActionRequest): Promise<RemoteResult<ProjectLifecycleActionResult>>;
  list(): Promise<RemoteResult<readonly ProjectSummary[]>>;
  create(
    input: CreateProjectRequest,
  ): Promise<RemoteResult<CreateProjectResult>>;
  get(input: GetProjectRequest, signal?: AbortSignal): Promise<RemoteResult<ProjectDetail>>;
  watch(input: GetProjectRequest): RemoteStreamHandle<ProjectDetail, never>;
  createSession(
    input: CreateProjectSessionRequest,
  ): Promise<RemoteResult<ProjectDetail>>;
  update(input: UpdateProjectRequest): Promise<RemoteResult<ProjectDetail>>;
  readSource(input: {
    readonly projectId: ProjectId;
    readonly source: NativeProjectSource;
  }, signal?: AbortSignal): Promise<RemoteResult<ProjectNativeSourceRead>>;
  queryHistory(
    input: { readonly projectId: ProjectId } & ProjectHistorySearchRequest, signal?: AbortSignal,
  ): Promise<RemoteResult<ProjectHistorySearchResult>>;
  readHistory(
    input: { readonly projectId: ProjectId } & ProjectHistoryReadRequest, signal?: AbortSignal,
  ): Promise<RemoteResult<ProjectHistoryReadResult>>;
  libraryList(input: LibraryListRequest, signal?: AbortSignal): Promise<RemoteResult<LibraryListing>>;
  libraryAdd(input: LibraryAddRequest): Promise<RemoteResult<LibraryEntry>>;
  libraryOpen(
    input: LibraryOpenRequest, signal?: AbortSignal,
  ): Promise<RemoteResult<LibraryOpenResult>>;
  libraryRemove(input: LibraryEntryRequest): Promise<RemoteResult<void>>;
  overviewRead(input: GetProjectRequest): Promise<RemoteResult<OverviewView>>;
  overviewSource(input: {
    readonly projectId: ProjectId;
    readonly reference: OverviewSourceRef;
  }): Promise<RemoteResult<OverviewSourceView>>;
  settingsEnvironment(input: {
    readonly projectId: ProjectId;
    readonly sessionId: ProjectSessionId;
  }): Promise<RemoteResult<ProjectEnvironmentView>>;
  settingsCatalog(): Promise<RemoteResult<ModelCatalog>>;
  executionDefaultsRead(
    input: GetProjectRequest,
  ): Promise<RemoteResult<ExecutionDefaultsView>>;
  executionDefaultsSave(input: {
    readonly projectId: ProjectId;
    readonly selection: ModelSelection | null;
    readonly expectedRevision: number;
  }): Promise<RemoteResult<SettingsWriteResult<ExecutionDefaults>>>;
  projectInstructionsRead(input: GetProjectRequest): Promise<RemoteResult<ProjectInstructions>>;
  projectInstructionsSave(input: { readonly projectId: ProjectId; readonly text: string; readonly expectedRevision: number }): Promise<RemoteResult<SettingsWriteResult<ProjectInstructions>>>;
  sessionInstructionsRead(input: {
    readonly projectId: ProjectId;
    readonly sessionId: ProjectSessionId;
  }): Promise<RemoteResult<SessionInstructions>>;
  sessionInstructionsSave(input: {
    readonly projectId: ProjectId;
    readonly sessionId: ProjectSessionId;
    readonly text: string;
    readonly expectedRevision: number;
  }): Promise<RemoteResult<SettingsWriteResult<SessionInstructions>>>;
  usage(input: ProjectUsageQuery, signal?: AbortSignal): Promise<RemoteResult<ProjectUsageResult>>;
  watchUsage(
    input: GetProjectRequest,
  ): RemoteStreamHandle<
    { readonly projectId: ProjectId; readonly revision: number },
    never
  >;
  memoryList(input: GetProjectRequest): Promise<RemoteResult<MemorySnapshot>>;
  memoryRead(
    input: ReadMemoryRequest,
  ): Promise<RemoteResult<ProjectMemory | undefined>>;
  memorySave(
    input: SaveMemoryRequest,
  ): Promise<RemoteResult<MemoryWriteResult>>;
  memoryWithdraw(
    input: WithdrawMemoryRequest,
  ): Promise<RemoteResult<MemoryWriteResult>>;
  memorySource(input: ReadMemorySourceRequest): Promise<RemoteResult<ProjectMemorySourceView>>;
  memorySourceContent(input: ReadMemorySourceContentRequest): Promise<RemoteResult<ProjectMemorySourceContentPage>>;
  watchMemoryChanges(
    input: GetProjectRequest,
    signal?: AbortSignal,
  ): RemoteStreamHandle<ProjectMemoryNotice, never>;
  backgroundBotStatus?(
    input: GetProjectRequest,
    signal?: AbortSignal,
  ): Promise<RemoteResult<ProjectBackgroundBotStatus>>;
  backgroundMemoryRetry?(
    input: GetProjectRequest,
    signal?: AbortSignal,
  ): Promise<RemoteResult<unknown>>;
}

export interface NativeFileOpenPort {
  canOpenWorkspacePath(): Promise<RemoteResult<boolean>>;
  openWorkspacePath(input: { readonly path: string }): Promise<RemoteResult<{ readonly opened: true }>>;
}

/** Product presentation mode never alters the stock SessionReference contract. */
export interface ProjectPanelReference {
  readonly reference: SessionReference;
  readonly readOnly: boolean;
  readonly detail: ProjectDetail;
  readonly session: ProjectSessionRecord;
}

/** Exact logical-to-physical binding offered to the stable draft/native owners. */
export interface ProjectLogicalBinding {
  readonly detail: ProjectDetail;
  readonly session: ProjectSessionRecord;
  readonly reference: SessionReference;
  readonly readOnly: boolean;
  readonly previousHostSessionId?: SessionId | undefined;
}

/** Permanent deletion invalidates unsubmitted logical input even if the following RPC fails. */
export type ProjectPermanentDeleteIntent =
  | { readonly kind: 'project'; readonly request: DeleteProjectRequest }
  | { readonly kind: 'execution'; readonly request: DeleteExecutionSessionRequest };

export interface ProjectPanelBindingPort {
  adoptDetail(detail: ProjectDetail): void;
  /** Synchronous: runs before the permanent-delete RPC and before its first await. */
  beforePermanentDelete?(input: ProjectPermanentDeleteIntent): void;
  /** Acquire from the real Live or Reader owner before any follow/history binding is opened. */
  retainPanelSession?(id: SessionId, options: SessionRetainOptions, readOnly: boolean): SessionReference;
  onLogicalBinding(binding: ProjectLogicalBinding): void | Promise<void>;
  /** Original exact source/read, forwarded only after its navigation was accepted. */
  onSourceFocus?(request: { readonly detail: ProjectDetail; readonly source: NativeProjectSource; readonly read: Pick<ProjectNativeSourceRead, 'items'> }): void | Promise<void>;
  /** Called only after every committed product occurrence released this source. */
  sourceInvalidated?(id: SessionId): void;
}

/** References presented by the Projects main panel's two embedded chats. */
export interface ProjectPanelReferences {
  readonly main: ProjectPanelReference;
  readonly mainIdentity: string;
  readonly executionIdentity?: string | undefined;
  /** The new physical binding is ready in the stable logical draft owner before presentation. */
  readonly inputReady?: Promise<void>;
  /** Holds this screen occurrence until its committed Providers unmount. */
  readonly mount: () => () => void;
  readonly execution?: ProjectPanelReference | undefined;
  readonly executionSessionId?: ProjectSessionId | undefined;
}

/** One validated request from a Project tool card to show a Project object in the main panel. */
export interface ProjectPanelNavigation {
  readonly id: number;
  readonly detail: ProjectDetail;
  readonly executionSessionId?: ProjectSessionId | undefined;
  readonly target: ProjectNavigationTarget;
}

/** Plain callbacks injected into the Projects panel. */
export interface ProjectsPanelActions {
  readonly renameExecutionSession: (input: RenameExecutionSessionRequest) => Promise<RenameExecutionSessionResult>;
  readonly deleteExecutionSession: (input: DeleteExecutionSessionRequest) => Promise<ProjectDeletionActionResult>;
  readonly deleteProject: (input: DeleteProjectRequest) => Promise<ProjectDeletionActionResult>;
  readonly executionLifecycle: (input: ExecutionLifecycleActionRequest) => Promise<ExecutionLifecycleActionResult>;
  readonly projectLifecycle: (input: ProjectLifecycleActionRequest) => Promise<ProjectLifecycleActionResult>;
  readonly hooks: {
    readonly projectDetail: HostObservable<ProjectDetail | undefined>;
    readonly projectWatchInterruption: HostObservable<ProjectWatchInterruption | undefined>;
    readonly projectMemoryNotice: HostObservable<ProjectMemoryNotice | undefined>;
    readonly projectNavigation: HostObservable<
      ProjectPanelNavigation | undefined
    >;
    readonly projectFileRequest: HostObservable<ProjectConversationFileRequest | undefined>;
  };
  readonly listProjects: () => Promise<readonly ProjectRecord[]>;
  readonly createProject: (
    input: CreateProjectRequest,
  ) => Promise<CreateProjectResult>;
  readonly getProject: (projectId: ProjectId) => Promise<ProjectDetail>;
  /** A speculative navigation read must not invalidate or replace the displayed bindings. */
  readonly readProjectSnapshot: (projectId: ProjectId, signal?: AbortSignal) => Promise<ProjectDetail>;
  readonly createExecutionSession: (
    input: CreateProjectSessionRequest,
  ) => Promise<ProjectDetail>;
  readonly updateProject: (
    input: UpdateProjectRequest,
  ) => Promise<ProjectDetail>;
  readonly readProjectSource: (
    projectId: ProjectId,
    source: NativeProjectSource, signal?: AbortSignal,
  ) => Promise<ProjectNativeSourceRead>;
  readonly queryHistory: (
    projectId: ProjectId,
    request: ProjectHistorySearchRequest, signal?: AbortSignal,
  ) => Promise<ProjectHistorySearchResult>;
  readonly readHistory: (
    projectId: ProjectId,
    request: ProjectHistoryReadRequest, signal?: AbortSignal,
  ) => Promise<ProjectHistoryReadResult>;
  readonly readConversationFile: ReadConversationFile;
  readonly dismissConversationFile: (id: number) => void;
  readonly returnToFileConversation: (request: ProjectConversationFileRequest) => Promise<void>;
  readonly locateProjectSource: (projectId: ProjectId, source: NativeProjectSource, read: Pick<ProjectNativeSourceRead, 'items'>) => Promise<void>;
  readonly libraryActions: LibraryClientActions;
  readonly openLibraryOriginal: (target: LibraryTarget) => Promise<void>;
  readonly overviewActions: OverviewClientActions;
  readonly overviewSource: (
    projectId: ProjectId,
    reference: OverviewSourceRef,
  ) => Promise<OverviewSourceView>;
  readonly memoryActions: (projectId: ProjectId) => ProjectMemorySettingsActions;
  readonly readBackgroundBotStatus?: (
    projectId: ProjectId,
    signal?: AbortSignal,
  ) => Promise<ProjectBackgroundBotStatus | undefined>;
  readonly retryBackgroundMemoryBot?: (
    projectId: ProjectId,
    signal?: AbortSignal,
  ) => Promise<ProjectBackgroundBotStatus | ProjectBackgroundBotStatus['memoryBot'] | void>;
  readonly memoryWatchDisconnected?: HostObservable<boolean>;
  readonly scheduleActions: (projectId: ProjectId) => ScheduleSettingsActions;
  readonly executionDefaultsActions: (
    projectId: ProjectId,
  ) => ExecutionDefaultsActions;
  readonly projectInstructionsActions: (projectId: ProjectId) => ProjectInstructionsActions;
  readonly sessionInstructionsActions: (
    projectId: ProjectId,
    sessionId: ProjectSessionId,
  ) => SessionInstructionsActions;
  readonly settingsEnvironment: (
    projectId: ProjectId,
    sessionId: ProjectSessionId,
  ) => Promise<ProjectEnvironmentView>;
  readonly usageActions: ProjectUsageActions;
  readonly watchProject: (detail: ProjectDetail) => void;
  /** Claim a viewing intent without changing the current screen; assert after each awaited read. */
  readonly beginNavigation: () => () => void;
  readonly openTarget: (
    projectId: ProjectId,
    target: ProjectNavigationTarget,
    expectedCarrier?: { readonly hostSessionId: string; readonly sessionCreatedAt?: number | undefined },
  ) => Promise<void>;
  readonly activate: (
    detail: ProjectDetail,
    executionSessionId?: ProjectSessionId,
  ) => ProjectPanelReferences;
  readonly focusConversationInput?: (role: "main" | "execution") => void;
  readonly release: () => void;
}

/** Project and navigation callbacks; the product's file owner supplies file actions. */
export type ProjectsPanelCoreActions = Omit<
  ProjectsPanelActions,
  'hooks' | 'readConversationFile' | 'dismissConversationFile' | 'returnToFileConversation'
> & {
  readonly hooks: Omit<ProjectsPanelActions['hooks'], 'projectFileRequest'>;
};

export function valueOf<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code, details: result.error.details });
  return result.value;
}
