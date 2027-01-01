import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ParserEngine } from '../src/parser/engine';
import { RepositoryModel } from '../src/model';
import { layoutGraph } from '../webview/layout';

describe('webview graph layout', () => {
  it.each(['typescript', 'react'])('lays out the %s fixture without hanging', async (fixture) => {
    const model = new RepositoryModel(new ParserEngine(path.resolve(__dirname, '../parser-wasm')));
    const snapshot = await model.scan([path.resolve(__dirname, `fixtures/${fixture}`)]);
    const result = await layoutGraph(snapshot, snapshot.functions, new Set());
    expect(result.nodes.some((node) => node.type === 'function')).toBe(true);
    expect(result.edges.length).toBeGreaterThan(0);
  }, 15000);

  it('does not leave edges pointing into collapsed file groups', async () => {
    const model = new RepositoryModel(new ParserEngine(path.resolve(__dirname, '../parser-wasm')));
    const snapshot = await model.scan([path.resolve(__dirname, 'fixtures/typescript')]);
    const collapsed = new Set(snapshot.files.map((file) => file.file));
    const result = await layoutGraph(snapshot, snapshot.functions, collapsed);
    expect(result.nodes.length).toBeGreaterThan(0);
    expect(result.nodes.every((node) => node.type === 'fileGroup')).toBe(true);
    expect(result.edges).toHaveLength(0);
  });
});
