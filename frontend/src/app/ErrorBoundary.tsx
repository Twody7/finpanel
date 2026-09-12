import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { fallback: ReactNode; children: ReactNode };
type State = { failed: boolean };

/**
 * Last line of defence around the whole router: without it a throw during render unmounts
 * the tree and leaves a blank white page with nothing to act on.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // Nothing user-facing: the fallback already explains itself, but a self-hoster reading
    // the browser console should still see what actually threw.
    console.error("Unhandled render error", error, info.componentStack);
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
