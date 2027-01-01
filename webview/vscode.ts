import type { WebviewMessage } from '../src/messages';

interface VsCodeApi {
  postMessage: (message: WebviewMessage) => void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
  }
}

// The fallback makes the bundle safe to render in a plain browser preview;
// in an extension webview the real API is always present.
export const vscode: VsCodeApi = typeof window !== 'undefined' && window.acquireVsCodeApi
  ? window.acquireVsCodeApi()
  : { postMessage: () => undefined };
