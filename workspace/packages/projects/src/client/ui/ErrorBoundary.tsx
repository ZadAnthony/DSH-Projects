import { Component, type ErrorInfo, type ReactNode } from "react";
import { projectCopy, type ProjectsTranslate } from "./copy.ts";
import { ErrorState } from "./patterns/States.tsx";

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  /** Reset captured error state whenever this identity changes. */
  readonly resetKey?: unknown;
  /** Optional Projects translate function for localized fallback copy. */
  readonly translate?: ProjectsTranslate | undefined;
  /** Optional custom title for the fallback ErrorState. */
  readonly title?: string;
  /** Optional custom description for the fallback ErrorState. */
  readonly description?: ReactNode;
  /** Optional custom retry button label. */
  readonly retryLabel?: string;
  /** Render the compact inline error presentation (e.g. inside a tool card). */
  readonly inline?: boolean;
  /** Optional scope identifier included in console diagnostics. */
  readonly scope?: string;
  /** Optional callback invoked when the user clicks retry. */
  readonly onReset?: () => void;
  /** Optional callback invoked when an error is captured. */
  readonly onError?: (error: Error, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  readonly error: Error | undefined;
  readonly resetKey: unknown;
}

/** Accessible React Error Boundary isolating render failures to their local surface. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    error: undefined,
    resetKey: this.props.resetKey,
  };

  static getDerivedStateFromError(error: unknown): Pick<ErrorBoundaryState, "error"> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState,
  ): Partial<ErrorBoundaryState> | null {
    if (!Object.is(props.resetKey, state.resetKey)) {
      return state.error !== undefined
        ? { error: undefined, resetKey: props.resetKey }
        : { resetKey: props.resetKey };
    }
    return null;
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const scope = this.props.scope ? ` [${this.props.scope}]` : "";
    console.error(`[dsh-projects] Render error${scope}:`, error, info.componentStack);
    this.props.onError?.(error, info);
  }

  private readonly handleRetry = (): void => {
    this.setState({ error: undefined });
    this.props.onReset?.();
  };

  override render(): ReactNode {
    if (this.state.error === undefined) return this.props.children;
    const copy = this.props.translate !== undefined ? projectCopy(this.props.translate) : undefined;
    const title = this.props.title ?? copy?.("wholeRead.ready.viewFailure") ?? "Something went wrong";
    const description =
      this.props.description ??
      (this.props.inline ? undefined : copy?.("wholeRead.ready.viewRecovery"));
    const retryLabel = this.props.retryLabel ?? copy?.("list.retry") ?? "Retry";
    const diagnosticLabel = copy?.("p5.panel.errorDetails") ?? "Error details";
    return (
      <ErrorState
        inline={this.props.inline}
        title={title}
        description={description}
        retry={this.handleRetry}
        retryLabel={retryLabel}
        diagnostic={{
          label: diagnosticLabel,
          content: this.state.error.message || String(this.state.error),
        }}
      />
    );
  }
}
