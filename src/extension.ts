import * as vscode from 'vscode';
import { CodeMapPanel } from './panel';
import type { ProjectSnapshot } from './types';

/** A small automation API also used by the real VS Code integration tests. */
export interface CodeMapExtensionApi {
  getSnapshot: () => ProjectSnapshot | undefined;
  getCursorFunctionId: () => string | null;
  openFunction: (id: string) => Promise<void>;
  close: () => void;
}

export function activate(context: vscode.ExtensionContext): CodeMapExtensionApi {
  const open = () => CodeMapPanel.createOrShow(context);
  context.subscriptions.push(
    vscode.commands.registerCommand('codemap.open', open),
    vscode.commands.registerCommand('codemap.refresh', () => {
      const panel = CodeMapPanel.createOrShow(context);
      void panel.load();
    }),
    vscode.commands.registerCommand('codemap.ai.configure', () => {
      const panel = CodeMapPanel.createOrShow(context);
      void panel.configureAi();
    })
  );
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.text = '$(map) CodeMap';
  status.tooltip = 'Open the interactive repository map';
  status.command = 'codemap.open';
  status.show();
  context.subscriptions.push(status);
  if (vscode.workspace.workspaceFolders?.length) {
    open();
  }
  return {
    getSnapshot: () => CodeMapPanel.current?.getSnapshot(),
    getCursorFunctionId: () => CodeMapPanel.current?.getCursorFunctionId() ?? null,
    openFunction: async (id: string) => {
      const panel = CodeMapPanel.current ?? CodeMapPanel.createOrShow(context);
      await panel.jumpToFunction(id);
    },
    close: () => CodeMapPanel.disposeCurrent()
  };
}

export function deactivate(): void {
  CodeMapPanel.disposeCurrent();
}
