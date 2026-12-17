import type { ErrorInfo, PropsWithChildren, ReactNode } from "react";
import { Component } from "react";
import type { AshkarClient } from "@ashkarhq/browser";

export interface ErrorBoundaryProps extends PropsWithChildren {
  client: AshkarClient;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  override state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.client.setContext("react", { componentStack: info.componentStack });
    void this.props.client.captureException(error);
  }

  reset(): void {
    this.setState({ hasError: false });
  }

  override render(): ReactNode {
    return this.state.hasError ? (this.props.fallback ?? null) : this.props.children;
  }
}
