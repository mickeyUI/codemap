import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ParserEngine } from '../src/parser/engine';
import { RepositoryModel } from '../src/model';
import { extractControlFlowTree } from '../src/parser/controlFlow';
import { isFunctionNode, walkNodes, type SyntaxNode } from '../src/parser/syntax';

const wasm = path.resolve(__dirname, '../parser-wasm');
const fixtures = path.resolve(__dirname, 'fixtures');

async function scan(fixture: string) {
  const model = new RepositoryModel(new ParserEngine(wasm), 500);
  const snapshot = await model.scan([path.join(fixtures, fixture)]);
  return { model, snapshot };
}

describe('static parser and P0 graph', () => {
  it('extracts Python docstrings, control flow, imports, and resolved calls', async () => {
    const { snapshot } = await scan('python');
    expect(snapshot.files.map((file) => file.file)).toEqual(['main.py', 'utils.py']);
    const main = snapshot.functions.find((fn) => fn.qualifiedName === 'main');
    const helper = snapshot.functions.find((fn) => fn.qualifiedName === 'helper');
    expect(main?.descriptionSource).toBe('docstring');
    expect(main?.description).toContain('sample calculation');
    expect(main?.flowTree?.some((step) => step.type === 'condition' && step.branches?.length === 2)).toBe(true);
    expect(helper?.controlFlow.map((event) => event.type)).toEqual(expect.arrayContaining(['start', 'loop', 'condition', 'early-return', 'end']));
    const fetch = snapshot.functions.find((fn) => fn.name === 'fetch_value');
    expect(fetch?.isAsync).toBe(true);
    expect(fetch?.controlFlow.map((event) => event.type)).toEqual(expect.arrayContaining(['try', 'catch', 'await']));
    expect(snapshot.edges.some((edge) => edge.source === main?.id && edge.target === helper?.id)).toBe(true);
    expect(snapshot.entryPoints.some((entry) => entry.id === main?.id)).toBe(true);
    expect(snapshot.libraries.find((library) => library.name === 'requests')?.builtIn).toBe(false);
    expect(snapshot.libraries.find((library) => library.name === 'os')?.builtIn).toBe(true);
  });

  it('resolves Python from-dot imports to sibling modules', async () => {
    const { snapshot } = await scan('python-relative');
    const main = snapshot.functions.find((fn) => fn.name === 'main');
    const helper = snapshot.functions.find((fn) => fn.name === 'helper');
    const absoluteMain = snapshot.functions.find((fn) => fn.name === 'absolute_main');
    expect(snapshot.edges.some((edge) => edge.source === main?.id && edge.target === helper?.id)).toBe(true);
    expect(snapshot.edges.some((edge) => edge.source === absoluteMain?.id && edge.target === helper?.id)).toBe(true);
  });

  it('resolves TypeScript named, default, and namespace imports', async () => {
    const { snapshot } = await scan('typescript');
    const main = snapshot.functions.find((fn) => fn.name === 'main');
    const add = snapshot.functions.find((fn) => fn.name === 'add');
    const format = snapshot.functions.find((fn) => fn.name === 'format');
    const compute = snapshot.functions.find((fn) => fn.name === 'compute');
    expect(main).toBeDefined();
    expect(snapshot.edges.some((edge) => edge.source === main?.id && edge.target === add?.id)).toBe(true);
    expect(snapshot.edges.some((edge) => edge.source === main?.id && edge.target === format?.id)).toBe(true);
    expect(snapshot.edges.some((edge) => edge.source === main?.id && edge.target === compute?.id)).toBe(true);
    expect(snapshot.functions.find((fn) => fn.name === 'format')?.descriptionSource).toBe('comment');
    expect(snapshot.summary.fileCount).toBe(4);
  });

  it('builds React component render trees and JSX call edges', async () => {
    const { snapshot } = await scan('react');
    const app = snapshot.functions.find((fn) => fn.name === 'App');
    const card = snapshot.functions.find((fn) => fn.name === 'Card');
    const child = snapshot.functions.find((fn) => fn.name === 'Child');
    expect(app?.isComponent).toBe(true);
    expect(app?.renderTree?.tag).toBe('main');
    expect(app?.renderTree?.children.map((node) => node.tag)).toEqual(['Child', 'Card']);
    expect(card?.renderTree?.children.map((node) => node.tag)).toEqual(['h1', 'Child']);
    expect(snapshot.edges.some((edge) => edge.source === app?.id && edge.target === child?.id)).toBe(true);
    expect(snapshot.edges.some((edge) => edge.source === app?.id && edge.target === card?.id)).toBe(true);
    expect(snapshot.libraries.some((library) => library.name === 'react')).toBe(true);
  });

  it('does not add ignored files through incremental updates', async () => {
    const { model, snapshot } = await scan('python');
    const ignoredPath = path.join(fixtures, 'python/ignored.py');
    expect(await model.updateFile(ignoredPath)).toBe(false);
    expect(model.snapshot().files).toHaveLength(snapshot.files.length);
    expect(model.snapshot().files.some((file) => file.file === 'ignored.py')).toBe(false);
  });

  it('re-parses only a saved file', async () => {
    const { model, snapshot } = await scan('typescript');
    const mainPath = path.join(fixtures, 'typescript/src/main.ts');
    const mathPath = path.join(fixtures, 'typescript/src/math.ts');
    const beforeMath = model.getParseCount(mathPath);
    const beforeMain = model.getParseCount(mainPath);
    expect(await model.updateFile(mainPath)).toBe(true);
    expect(model.getParseCount(mainPath)).toBe(beforeMain + 1);
    expect(model.getParseCount(mathPath)).toBe(beforeMath);
    expect(model.snapshot().functions.length).toBe(snapshot.functions.length);
  });

  it('extracts structured TSX if/else branches without entering nested functions', async () => {
    const source = `export function App({ ready }) {\n  if (ready) {\n    foo();\n  } else {\n    bar();\n  }\n  return <Child />;\n}`;
    const engine = new ParserEngine(wasm);
    const tree = await engine.parse(source, 'tsx');
    try {
      let functionNode: SyntaxNode | undefined;
      walkNodes(tree.rootNode, (node) => {
        if (!functionNode && isFunctionNode(node)) functionNode = node;
      });
      expect(functionNode).toBeDefined();
      const steps = extractControlFlowTree(functionNode!, source);
      expect(steps).toHaveLength(2);
      const condition = steps.find((step) => step.type === 'condition');
      expect(condition?.branches?.map((branch) => branch.kind)).toEqual(['then', 'else']);
      expect(condition?.branches?.[0].startLine).toBeLessThanOrEqual(3);
      expect(condition?.branches?.[0].endLine).toBeGreaterThanOrEqual(3);
      expect(condition?.branches?.[1].startLine).toBeLessThanOrEqual(5);
      expect(condition?.branches?.[1].endLine).toBeGreaterThanOrEqual(5);
    } finally {
      tree.delete();
    }
  });
});
