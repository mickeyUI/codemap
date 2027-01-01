import assert from 'node:assert/strict';
import path from 'node:path';
import * as vscode from 'vscode';
import type { CodeMapExtensionApi } from '../../src/extension';
import type { ProjectSnapshot } from '../../src/types';

const delay = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitFor<T>(read: () => T | undefined, predicate: (value: T) => boolean, timeout = 30000): Promise<T> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = read();
    if (value !== undefined && predicate(value)) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for CodeMap state. Last value: ${JSON.stringify(read())}`);
}

/** @vscode/test-electron loads this module and awaits run(). */
export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<CodeMapExtensionApi>('codemap.codemap-vscode');
  assert.ok(extension, 'CodeMap extension was not discovered.');
  const api = await extension.activate();
  const fixtureName = process.env.CODEMAP_FIXTURE_NAME ?? 'python';
  const fixture = process.env.CODEMAP_FIXTURE;
  assert.ok(fixture, 'CODEMAP_FIXTURE is required.');
  const expectedFiles = fixtureName === 'python' ? 2 : fixtureName === 'typescript' ? 4 : 3;
  const snapshot = await waitFor(
    () => api.getSnapshot(),
    (value: ProjectSnapshot) => value.files.length === expectedFiles && value.summary.functionCount > 0
  );
  assert.equal(snapshot.files.length, expectedFiles);
  assert.equal(snapshot.issues.filter((issue) => issue.reason.startsWith('Parse failed')).length, 0, JSON.stringify(snapshot.issues));
  assert.ok(snapshot.functions.length > 0);
  assert.ok(snapshot.summary.callCount > 0);

  if (fixtureName === 'python') {
    assert.ok(snapshot.functions.some((fn) => fn.name === 'main' && fn.descriptionSource === 'docstring'));
    assert.ok(snapshot.edges.some((edge) => !edge.unknown));
  } else if (fixtureName === 'typescript') {
    assert.ok(snapshot.functions.some((fn) => fn.name === 'format' && fn.isDefaultExport));
    assert.ok(snapshot.edges.some((edge) => edge.target.includes('math.ts') && !edge.unknown));
  } else {
    const app = snapshot.functions.find((fn) => fn.name === 'App');
    assert.equal(app?.renderTree?.tag, 'main');
    assert.ok(snapshot.edges.some((edge) => edge.source === app?.id && !edge.unknown));
  }

  const target = snapshot.functions.find((fn) => fn.name === (fixtureName === 'react' ? 'App' : 'main')) ?? snapshot.functions[0];
  await api.openFunction(target.id);
  const editor = vscode.window.activeTextEditor;
  assert.ok(editor, 'Opening a function did not create an editor.');
  assert.equal(path.resolve(editor.document.uri.fsPath), path.resolve(target.absolutePath));
  assert.equal(editor.selection.active.line, target.startLine - 1);
  await waitFor(() => api.getCursorFunctionId() ?? undefined, (id) => id === target.id);

  if (typeof vscode.TabInputWebview !== 'undefined') {
    const hasWebview = vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview));
    assert.ok(hasWebview, 'CodeMap webview panel was not opened.');
  }

  // Dispose the panel explicitly so the headless extension host does not race
  // webview teardown with its own shutdown.
  api.close();
}
