import {
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { ProjectDetail, ProjectSessionRecord } from "../../public-types.ts";
import type { ProjectsPanelActions } from "../controller.ts";
import {
  creationError,
  type ExecutionCreationIssue,
} from "../sessions/ExecutionSessionsView.tsx";
import type {
  Screen,
  useWorkspaceLayout,
} from "./useWorkspaceLayout.ts";

export interface ExecutionCreationDraft {
  readonly title: string;
  readonly issue?: ExecutionCreationIssue;
  readonly previousIssue?: ExecutionCreationIssue;
}

export interface ResolvedExecutionCreation {
  readonly creationDraft: ExecutionCreationDraft | undefined;
  readonly previousCreation: boolean;
  readonly creationIssue: ExecutionCreationIssue | undefined;
  readonly retainedIssue: ExecutionCreationIssue | undefined;
}

export function useExecutionCreation({
  screen,
  setScreen,
  projectDetail,
  busy,
  setBusy,
  setError,
  viewEpoch,
  createExecutionSession,
  getProject,
  watchProject,
  activate,
  layout,
  setSettingsWindow,
}: {
  readonly screen: Screen;
  readonly setScreen: Dispatch<SetStateAction<Screen>>;
  readonly projectDetail: ProjectDetail | undefined;
  readonly busy: boolean;
  readonly setBusy: Dispatch<SetStateAction<boolean>>;
  readonly setError: Dispatch<SetStateAction<string | undefined>>;
  readonly viewEpoch: MutableRefObject<number>;
  readonly createExecutionSession: ProjectsPanelActions["createExecutionSession"];
  readonly getProject: ProjectsPanelActions["getProject"];
  readonly watchProject: ProjectsPanelActions["watchProject"];
  readonly activate: ProjectsPanelActions["activate"];
  readonly layout: ReturnType<typeof useWorkspaceLayout>;
  readonly setSettingsWindow: (value: undefined) => void;
}) {
  const [executionCreateOrigin, setExecutionCreateOrigin] = useState<
    "central" | "overview"
  >();
  const [executionCreations, setExecutionCreations] = useState<
    Record<string, ExecutionCreationDraft>
  >({});
  const executionCreationOperation = useRef<
    | {
        readonly id: symbol;
        readonly epoch: number;
      }
    | undefined
  >(undefined);
  const executionCreatePending = useRef(new Set<string>());

  const checkExecutionCreation = async (
    projectId: string,
    issue: ExecutionCreationIssue,
    epoch: number,
    previous = false,
  ): Promise<void> => {
    if (viewEpoch.current !== epoch) return;
    if (executionCreationOperation.current?.epoch === epoch) return;
    const operation = { id: Symbol(), epoch };
    executionCreationOperation.current = operation;
    setExecutionCreations((current) =>
      current[projectId] === undefined
        ? current
        : {
            ...current,
            [projectId]: {
              ...current[projectId]!,
              [previous ? "previousIssue" : "issue"]: {
                ...issue,
                checking: true,
                readError: undefined,
              },
            },
          },
    );
    try {
      // Reading an uncertain result must not activate a carrier or reset the user's other views.
      const detail = await getProject(projectId);
      if (
        viewEpoch.current !== epoch ||
        executionCreationOperation.current !== operation
      )
        return;
      if (detail.project.id !== projectId)
        throw new Error("Creation result returned a different project");
      watchProject(detail);
      setExecutionCreations((current) =>
        current[projectId] === undefined
          ? current
          : {
              ...current,
              [projectId]: {
                ...current[projectId]!,
                [previous ? "previousIssue" : "issue"]: {
                  ...issue,
                  checking: false,
                  checkedDetail: detail,
                  readError: undefined,
                },
              },
            },
      );
    } catch (error) {
      if (
        viewEpoch.current === epoch &&
        executionCreationOperation.current === operation
      )
        setExecutionCreations((current) =>
          current[projectId] === undefined
            ? current
            : {
                ...current,
                [projectId]: {
                  ...current[projectId]!,
                  [previous ? "previousIssue" : "issue"]: {
                    ...issue,
                    checking: false,
                    checkedDetail: undefined,
                    readError: creationError(error).message,
                  },
                },
              },
        );
    } finally {
      if (executionCreationOperation.current === operation)
        executionCreationOperation.current = undefined;
    }
  };

  const createExecution = async (title: string): Promise<void> => {
    if (
      screen.kind !== "project" ||
      projectDetail?.project.id !== screen.projectId ||
      projectDetail.project.archived ||
      busy ||
      executionCreatePending.current.has(screen.projectId) ||
      executionCreationOperation.current?.epoch === viewEpoch.current ||
      executionCreations[screen.projectId]?.issue?.partial
    )
      return;
    const projectId = screen.projectId;
    const previousSessions = new Set(
      projectDetail.sessions.map((session) => session.id),
    );
    const epoch = ++viewEpoch.current;
    executionCreatePending.current.add(projectId);
    setExecutionCreations((current) => ({
      ...current,
      [projectId]: { title, previousIssue: current[projectId]?.previousIssue },
    }));
    setBusy(true);
    setError(undefined);
    let createdDetail: ProjectDetail | undefined;
    let createdSession: ProjectSessionRecord | undefined;
    try {
      const detail = await createExecutionSession({
        projectId,
        ...(title.trim() === "" ? {} : { title: title.trim() }),
      });
      if (viewEpoch.current !== epoch) return;
      createdDetail = detail;
      const added = detail.sessions.filter(
        (session) =>
          session.role === "execution" && !previousSessions.has(session.id),
      );
      const session = added.length === 1 ? added[0] : undefined;
      if (detail.project.id !== projectId || session === undefined)
        throw new Error(
          "Projects createSession returned no unique new execution session",
        );
      createdSession = session;
      watchProject(detail);
      setScreen({
        kind: "project",
        projectId: detail.project.id,
        references: activate(detail, session.id),
      });
      layout.setVisibleConversation("execution");
      layout.setShowExecutionList(false);
      layout.setOverviewOpen(false);
      layout.setSideView("sessions");
      layout.setFeedbackFocus(session.id);
      setExecutionCreateOrigin(undefined);
      setExecutionCreations((current) => {
        const next = { ...current };
        const previousIssue = current[projectId]?.previousIssue;
        if (previousIssue === undefined) delete next[projectId];
        else next[projectId] = { title: "", previousIssue };
        return next;
      });
      setSettingsWindow(undefined);
    } catch (error) {
      if (viewEpoch.current !== epoch) return;
      const failure = creationError(error);
      // Transport/unclassified failures do not prove that the writer rejected the request.
      const rejected =
        failure.code !== undefined &&
        [
          "gateway/bad-request",
          "projects/archived",
          "projects/not-ready",
          "projects/closing",
        ].includes(failure.code);
      const partial = !rejected || createdDetail !== undefined;
      const details =
        failure.details !== null && typeof failure.details === "object"
          ? (failure.details as {
              projectId?: unknown;
              sessionId?: unknown;
              carrierId?: unknown;
            })
          : undefined;
      const issue: ExecutionCreationIssue = {
        ...failure,
        partial,
        submittedTitle: title,
        ...(createdSession === undefined
          ? details?.projectId === projectId
            ? {
                ...(typeof details.sessionId === "string"
                  ? { sessionId: details.sessionId }
                  : {}),
                ...(typeof details.carrierId === "string"
                  ? { carrierId: details.carrierId }
                  : {}),
              }
            : {}
          : {
              sessionId: createdSession.id,
              carrierId: createdSession.hostSessionId,
            }),
      };
      setExecutionCreations((current) => ({
        ...current,
        [projectId]: {
          title,
          issue,
          previousIssue: current[projectId]?.previousIssue,
        },
      }));
      if (partial) await checkExecutionCreation(projectId, issue, epoch);
    } finally {
      executionCreatePending.current.delete(projectId);
      if (viewEpoch.current === epoch) setBusy(false);
    }
  };

  const resolveProjectCreation = (
    detail: ProjectDetail,
  ): ResolvedExecutionCreation => {
    const creationDraft = executionCreations[detail.project.id];
    const previousCreation =
      creationDraft?.issue === undefined &&
      creationDraft?.previousIssue !== undefined;
    const storedCreationIssue =
      creationDraft?.issue ?? creationDraft?.previousIssue;
    const creationIssue =
      storedCreationIssue === undefined
        ? undefined
        : {
            ...storedCreationIssue,
            ...(storedCreationIssue.checkedDetail === undefined
              ? {}
              : { checkedDetail: detail }),
            checking:
              storedCreationIssue.checking &&
              executionCreationOperation.current?.epoch === viewEpoch.current,
          };
    const retainedIssue =
      creationDraft?.issue === undefined
        ? undefined
        : creationDraft.previousIssue;
    return { creationDraft, previousCreation, creationIssue, retainedIssue };
  };

  const startAnotherCreation = (
    projectId: string,
    issue: ExecutionCreationIssue,
    overviewOpen: boolean,
  ): void => {
    // Preparing an independent draft is not a retry and sends no request.
    setExecutionCreations((current) => ({
      ...current,
      [projectId]: {
        title: "",
        previousIssue: issue,
      },
    }));
    setExecutionCreateOrigin(overviewOpen ? "overview" : "central");
  };

  const updateCreationTitle = (projectId: string, title: string): void => {
    setExecutionCreations((current) => ({
      ...current,
      [projectId]: {
        title,
        previousIssue: current[projectId]?.previousIssue,
        ...(current[projectId]?.issue?.partial
          ? { issue: current[projectId]!.issue }
          : {}),
      },
    }));
  };

  return {
    executionCreateOrigin,
    setExecutionCreateOrigin,
    checkExecutionCreation,
    createExecution,
    resolveProjectCreation,
    startAnotherCreation,
    updateCreationTitle,
  };
}
