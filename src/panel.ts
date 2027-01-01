import path from 'node:path';
import * as vscode from 'vscode';
import { AiService, type AiProvider, type AiProviderSetting, type AiSettings } from './ai/service';
import type { ExtensionMessage, WebviewMessage } from './messages';
import { ParserEngine } from './parser/engine';
import { RepositoryModel } from './model';
import type { FunctionNode } from './types';
import { webviewHtml } from './webviewHtml';

const SECRET_KEYS = {
  gemini: 'codemap.ai.geminiKey',
  groq: 'codemap.ai.groqKey'
} as const;

/** Owns the VS Code side of the panel and all editor/AI side effects. */
export class CodeMapPanel {
  static current: CodeMapPanel | undefined;
  private readonly model: RepositoryModel;
  private readonly ai: AiService;
  private readonly roots: string[];
  private readonly disposables: vscode.Disposable[] = [];
  private selectedEntryId: string | null = null;
  private lastCursorId: string | null = null;
  private loadVersion = 0;
  private disposed = false;

  static createOrShow(context: vscode.ExtensionContext): CodeMapPanel {
    if (CodeMapPanel.current) {
      // Reveal without choosing a new column; choosing Beside can replace the
      // active editor in VS Code's test host and dispose the webview.
      CodeMapPanel.current.panel.reveal();
      return CodeMapPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      'codemap.repository',
      'CodeMap',
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
      }
    );
    CodeMapPanel.current = new CodeMapPanel(context, panel);
    void CodeMapPanel.current.load();
    return CodeMapPanel.current;
  }

  static disposeCurrent(): void {
    CodeMapPanel.current?.dispose();
  }

  private constructor(private readonly context: vscode.ExtensionContext, private readonly panel: vscode.WebviewPanel) {
    this.roots = vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? [];
    this.model = new RepositoryModel(
      new ParserEngine(context.asAbsolutePath('parser-wasm')),
      vscode.workspace.getConfiguration('codemap').get<number>('maxFiles', 500)
    );
    this.ai = new AiService(
      () => this.aiSettings(),
      async (provider) => provider === 'ollama' ? undefined : await context.secrets.get(provider === 'gemini' ? SECRET_KEYS.gemini : SECRET_KEYS.groq),
      (provider) => this.requestConsent(provider)
    );
    this.panel.webview.html = webviewHtml(this.panel.webview, context.extensionUri);
    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((message: WebviewMessage) => {
        void this.handleMessage(message).catch((error: unknown) => {
          this.post({ type: 'aiError', message: (error as Error).message });
        });
      }),
      this.panel.onDidDispose(() => this.dispose()),
      vscode.workspace.onDidSaveTextDocument((document) => {
        void this.updateSavedDocument(document);
      }),
      vscode.workspace.onDidDeleteFiles((event) => {
        for (const uri of event.files) {
          this.model.removeFile(uri.fsPath);
        }
        if (event.files.length > 0) {
          this.postSnapshot();
        }
      }),
      vscode.workspace.onDidCreateFiles((event) => {
        void this.updateCreatedFiles(event.files);
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => this.syncCursor(event.textEditor)),
      vscode.window.onDidChangeActiveTextEditor((editor) => this.syncCursor(editor)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('codemap.maxFiles')) {
          void this.load();
        } else if (event.affectsConfiguration('codemap.ai')) {
          void this.postAiStatus();
        }
      })
    );
  }

  async load(): Promise<void> {
    if (this.disposed) return;
    const version = ++this.loadVersion;
    this.post({ type: 'progress', current: 0, total: 0, file: '' });
    if (this.roots.length === 0) {
      this.post({ type: 'notice', message: 'Open a folder containing Python, JavaScript, TypeScript, JSX, or TSX files to build a map.' });
      this.postSnapshot();
      await this.postAiStatus();
      return;
    }
    try {
      const snapshot = await this.model.scan(this.roots, (current, total, file) => {
        if (version === this.loadVersion) {
          this.post({ type: 'progress', current, total, file });
        }
      });
      if (version !== this.loadVersion || this.disposed) return;
      this.post({ type: 'snapshot', snapshot });
      const status = await this.ai.status();
      if (version === this.loadVersion) {
        this.post({ type: 'aiStatus', status });
        if (status.enabled) {
          void this.handleSummary();
        }
      }
    } catch (error) {
      console.error('[CodeMap] scan failed', error);
      if (version === this.loadVersion) {
        this.post({ type: 'error', message: `CodeMap could not scan this workspace: ${(error as Error).message}` });
        this.postSnapshot();
      }
    }
  }

  private async handleMessage(message: WebviewMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.postSnapshot();
        this.post({ type: 'entry', functionId: this.selectedEntryId });
        await this.postAiStatus();
        break;
      case 'jump':
        await this.jumpToFunction(message.functionId);
        break;
      case 'setEntry':
        this.selectedEntryId = message.functionId;
        this.post({ type: 'entry', functionId: this.selectedEntryId });
        break;
      case 'refresh':
        await this.load();
        break;
      case 'describe':
        await this.handleDescribe(message.functionId);
        break;
      case 'summarize':
        await this.handleSummary();
        break;
      case 'resolve':
        await this.handleResolve(message.callId);
        break;
      case 'reviewAiSuggestion':
        this.handleAiReview(message.callId, message.accepted);
        break;
      case 'configureAI':
        await this.configureAi();
        break;
      case 'clearAI':
        await this.clearAi();
        break;
    }
  }

  private async updateSavedDocument(document: vscode.TextDocument): Promise<void> {
    if (document.uri.scheme !== 'file') return;
    const updated = await this.model.updateFile(document.uri.fsPath);
    if (updated) {
      this.postSnapshot();
    }
  }

  private async updateCreatedFiles(files: readonly vscode.Uri[]): Promise<void> {
    let updated = false;
    for (const uri of files) {
      if (uri.scheme === 'file' && await this.model.updateFile(uri.fsPath)) {
        updated = true;
      }
    }
    if (updated) this.postSnapshot();
  }

  async jumpToFunction(id: string): Promise<void> {
    const fn = this.model.getFunction(id);
    if (!fn) return;
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(fn.absolutePath));
    // Do not replace the webview when it occupies column one. Open the source
    // in the opposite column so the map remains available for subsequent clicks.
    const editorColumn = vscode.ViewColumn.Beside;
    const editor = await vscode.window.showTextDocument(document, { viewColumn: editorColumn, preserveFocus: false });
    const position = new vscode.Position(Math.max(0, fn.startLine - 1), Math.max(0, fn.startColumn - 1));
    editor.selection = new vscode.Selection(position, position);
    this.syncCursor(editor);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
  }

  private syncCursor(editor: vscode.TextEditor | undefined): void {
    if (!editor || editor.document.uri.scheme !== 'file') {
      if (this.lastCursorId !== null) {
        this.lastCursorId = null;
        this.post({ type: 'cursor', functionId: null });
      }
      return;
    }
    const line = editor.selection.active.line + 1;
    const absolutePath = path.resolve(editor.document.uri.fsPath);
    const candidates = this.model.snapshot().functions.filter((fn) =>
      path.resolve(fn.absolutePath) === absolutePath && line >= fn.startLine && line <= fn.endLine
    );
    candidates.sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine) || a.startLine - b.startLine);
    const id = candidates[0]?.id ?? null;
    if (id !== this.lastCursorId) {
      this.lastCursorId = id;
      this.post({ type: 'cursor', functionId: id });
    }
  }

  private aiSettings(): AiSettings {
    const configuration = vscode.workspace.getConfiguration('codemap');
    const provider = this.context.workspaceState.get<AiProviderSetting>('codemap.ai.provider')
      ?? configuration.get<AiProviderSetting>('ai.provider', 'off');
    return {
      provider,
      geminiModel: configuration.get<string>('ai.geminiModel', 'gemini-3.8-flash'),
      groqModel: configuration.get<string>('ai.groqModel', 'openai/gpt-oss-20b'),
      ollamaModel: configuration.get<string>('ai.ollamaModel', 'llama3.2'),
      ollamaUrl: configuration.get<string>('ai.ollamaUrl', 'http://127.0.0.1:11434'),
      consentGranted: this.context.workspaceState.get<boolean>('codemap.ai.cloudConsent', false)
    };
  }

  private async requestConsent(provider: AiProvider): Promise<boolean> {
    if (provider === 'ollama' || this.context.workspaceState.get<boolean>('codemap.ai.cloudConsent', false)) {
      return true;
    }
    const choice = await vscode.window.showWarningMessage(
      `CodeMap would send repository code or static project context to ${provider}. Continue only if you trust this provider.`,
      { modal: true },
      'Allow for this workspace',
      'Cancel'
    );
    const granted = choice === 'Allow for this workspace';
    if (granted) {
      await this.context.workspaceState.update('codemap.ai.cloudConsent', true);
    }
    return granted;
  }

  private async postAiStatus(): Promise<void> {
    const status = await this.ai.status();
    this.post({ type: 'aiStatus', status });
  }

  private async handleDescribe(id: string): Promise<void> {
    const fn = this.model.getFunction(id);
    if (!fn) {
      this.post({ type: 'aiError', message: 'That function is no longer in the current map.' });
      return;
    }
    const status = await this.ai.status();
    if (!status.enabled || fn.descriptionSource === 'docstring' || fn.descriptionSource === 'comment') {
      this.post({
        type: 'aiDescription', functionId: id, text: fn.description,
        source: 'offline', label: fn.descriptionSource === 'signature' ? 'Offline signature · AI is off' : 'Source documentation'
      });
      return;
    }
    try {
      const text = await this.ai.describe(fn);
      this.post({ type: 'aiDescription', functionId: id, text, source: 'ai', label: `AI · ${status.provider}` });
    } catch (error) {
      this.post({ type: 'aiError', message: (error as Error).message });
      this.post({ type: 'aiDescription', functionId: id, text: fn.description, source: 'offline', label: 'Offline signature' });
    }
  }

  private async handleSummary(): Promise<void> {
    const status = await this.ai.status();
    if (!status.enabled) {
      this.post({ type: 'aiSummary', text: '', source: 'basic', label: 'Basic statistics · AI is off' });
      return;
    }
    try {
      const text = await this.ai.summarize(this.model.snapshot());
      this.post({ type: 'aiSummary', text, source: 'ai', label: `AI summary · ${status.provider}` });
    } catch (error) {
      this.post({ type: 'aiError', message: (error as Error).message });
      this.post({ type: 'aiSummary', text: '', source: 'basic', label: 'Basic statistics · AI unavailable' });
    }
  }

  private async handleResolve(callId: string): Promise<void> {
    const status = await this.ai.status();
    if (!status.enabled) {
      this.post({ type: 'aiError', message: 'Enable an AI provider to resolve unknown calls.' });
      return;
    }
    const snapshot = this.model.snapshot();
    const call = snapshot.callSites.find((candidate) => candidate.id === callId && candidate.status === 'unknown');
    if (!call) return;
    const candidates = snapshot.functions
      .map((fn) => this.model.getFunction(fn.id))
      .filter((fn): fn is FunctionNode => Boolean(fn));
    try {
      const targetId = await this.ai.resolveCall(call, candidates);
      const target = candidates.find((fn) => fn.id === targetId);
      if (!targetId || !target || !this.model.stageAiResolution(callId, targetId, `AI proposed ${target.qualifiedName}; review required.`)) {
        this.post({ type: 'aiError', message: 'No exact AI target was suggested; the call remains unknown.' });
        return;
      }
      // A suggestion is never applied to edges, calls, or data flow until the
      // user explicitly accepts it in the details panel.
      this.postSnapshot();
      this.post({ type: 'notice', message: `AI suggested ${target.qualifiedName}. Accept or reject the suggestion in Function details.` });
    } catch (error) {
      this.post({ type: 'aiError', message: (error as Error).message });
    }
  }

  private handleAiReview(callId: string, accepted: boolean): void {
    if (!this.model.reviewAiSuggestion(callId, accepted)) {
      this.post({ type: 'aiError', message: 'That AI suggestion is no longer available; the call remains unknown.' });
      return;
    }
    this.postSnapshot();
    this.post({ type: 'notice', message: accepted
      ? 'AI suggestion accepted. The reviewed relationship is now marked as AI-guessed.'
      : 'AI suggestion rejected. The call remains explicitly unknown.' });
  }

  async configureAi(): Promise<void> {
    const picks = [
      { label: 'Off', value: 'off' as const, description: 'Use only local static analysis' },
      { label: 'Gemini', value: 'gemini' as const, description: 'Cloud provider; explicit consent required' },
      { label: 'Groq', value: 'groq' as const, description: 'Cloud provider; explicit consent required' },
      { label: 'Ollama', value: 'ollama' as const, description: 'Local server; no cloud consent required' }
    ];
    const selected = await vscode.window.showQuickPick(picks, { placeHolder: 'Choose an optional AI provider' });
    if (!selected) return;
    await this.context.workspaceState.update('codemap.ai.provider', selected.value);
    if (selected.value === 'gemini' || selected.value === 'groq') {
      const key = await vscode.window.showInputBox({
        title: `${selected.label} API key`,
        prompt: 'Stored in VS Code SecretStorage. It is never sent to the webview.',
        password: true,
        ignoreFocusOut: true
      });
      if (key !== undefined) {
        if (key.trim()) {
          await this.context.secrets.store(SECRET_KEYS[selected.value], key.trim());
        } else {
          await this.context.secrets.delete(SECRET_KEYS[selected.value]);
        }
      }
    }
    await this.postAiStatus();
    vscode.window.showInformationMessage(`CodeMap AI provider set to ${selected.label}.`);
  }

  private async clearAi(): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      'Clear CodeMap AI keys, consent, pending suggestions, and reviewed AI edges? Static analysis will remain available.',
      { modal: true },
      'Clear AI',
      'Cancel'
    );
    if (choice !== 'Clear AI') return;
    await this.context.secrets.delete(SECRET_KEYS.gemini);
    await this.context.secrets.delete(SECRET_KEYS.groq);
    await this.context.workspaceState.update('codemap.ai.provider', 'off');
    await this.context.workspaceState.update('codemap.ai.cloudConsent', false);
    this.model.clearAiResolutions();
    this.postSnapshot();
    await this.postAiStatus();
  }

  getSnapshot() {
    return this.model.snapshot();
  }

  getCursorFunctionId(): string | null {
    return this.lastCursorId;
  }

  private postSnapshot(): void {
    this.post({ type: 'snapshot', snapshot: this.model.snapshot() });
  }

  private post(message: ExtensionMessage): void {
    if (!this.disposed) {
      void this.panel.webview.postMessage(message);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const disposable of this.disposables.splice(0)) {
      disposable.dispose();
    }
    if (CodeMapPanel.current === this) {
      CodeMapPanel.current = undefined;
    }
    this.panel.dispose();
  }
}
