import { describe, expect, it } from 'vitest';
import type { GraphEdge, ProjectSnapshot, PublicFunction } from '../src/types';
import {
  FLOW_CALLEE_LIMIT,
  FLOW_OVERVIEW_LIMIT,
  FLOW_UNKNOWN_LIMIT,
  getFlowView
} from '../webview/flow';
import { layoutGraph } from '../webview/layout';

function fn(id: string, overrides: Partial<PublicFunction> = {}): PublicFunction {
  return {
    id,
    file: `${id}.ts`,
    absolutePath: `/tmp/${id}.ts`,
    root: '/tmp',
    language: 'typescript',
    name: id,
    qualifiedName: id,
    kind: 'function',
    startLine: 1,
    startColumn: 1,
    endLine: 2,
    endColumn: 1,
    signature: `function ${id}()`,
    description: '',
    descriptionSource: 'signature',
    isAsync: false,
    isExported: false,
    isDefaultExport: false,
    isComponent: false,
    controlFlow: [],
    ...overrides
  };
}

function edge(source: string, target: string, unknown = false): GraphEdge {
  return { id: `${source}->${target}`, source, target, unknown, dashed: unknown };
}

function snapshot(functions: PublicFunction[], edges: GraphEdge[], entryIds: string[] = []): ProjectSnapshot {
  return {
    files: [],
    functions,
    edges,
    callSites: [],
    entryPoints: entryIds.map((id) => ({ id, name: id, file: `${id}.ts`, reason: 'test entry', auto: true })),
    libraries: [],
    summary: {
      fileCount: 0,
      functionCount: functions.length,
      callCount: edges.length,
      resolvedCallCount: edges.filter((item) => !item.unknown).length,
      unknownCallCount: edges.filter((item) => item.unknown).length,
      libraryCount: 0,
      languageCounts: { typescript: functions.length },
      linesOfCode: functions.length
    },
    issues: [],
    truncated: false,
    generatedAt: 0
  };
}

describe('hierarchical flow selection', () => {
  it('keeps the focused overview at the entry instead of including transitive helpers', () => {
    const main = fn('main');
    const helper = fn('helper');
    const nested = fn('nested');
    const project = snapshot([main, helper, nested], [edge('main', 'helper'), edge('helper', 'nested')], ['main']);
    const view = getFlowView(project, { entryId: 'main', path: [], focusEntry: true });
    expect(view.kind).toBe('overview');
    expect(view.functions.map((item) => item.id)).toEqual(['main']);
    expect(view.edges).toHaveLength(0);
  });

  it('shows direct callees on drill-down and another level only after another click', () => {
    const main = fn('main');
    const helper = fn('helper');
    const nested = fn('nested');
    const project = snapshot([main, helper, nested], [edge('main', 'helper'), edge('helper', 'nested')], ['main']);
    const first = getFlowView(project, { entryId: 'main', path: ['main'], focusEntry: true });
    expect(first.functions.map((item) => item.id)).toEqual(['main', 'helper']);
    expect(first.edges.map((item) => item.target)).toEqual(['helper']);
    const second = getFlowView(project, { entryId: 'main', path: ['main', 'helper'], focusEntry: true });
    expect(second.functions.map((item) => item.id)).toEqual(['helper', 'nested']);
  });

  it('bounds large detail views and retains a bounded set of unknown calls', () => {
    const main = fn('main');
    const callees = Array.from({ length: FLOW_CALLEE_LIMIT + 5 }, (_, index) => fn(`callee${index}`));
    const resolved = callees.map((callee) => edge('main', callee.id));
    const unknown = Array.from({ length: FLOW_UNKNOWN_LIMIT + 3 }, (_, index) => edge('main', `unknown::call${index}`, true));
    const project = snapshot([main, ...callees], [...resolved, ...unknown], ['main']);
    const view = getFlowView(project, { entryId: 'main', path: ['main'], focusEntry: true });
    expect(view.functions).toHaveLength(FLOW_CALLEE_LIMIT + 1);
    expect(view.edges.filter((item) => item.unknown)).toHaveLength(FLOW_UNKNOWN_LIMIT);
    expect(view.unknownCount).toBe(FLOW_UNKNOWN_LIMIT + 3);
    expect(view.truncated).toBe(true);
  });

  it('caps the unfocused overview and keeps the selected entry first', () => {
    const functions = Array.from({ length: FLOW_OVERVIEW_LIMIT + 4 }, (_, index) => fn(`entry${index}`));
    const project = snapshot(functions, [], functions.map((item) => item.id));
    const view = getFlowView(project, { entryId: 'entry2', path: [], focusEntry: false });
    expect(view.functions).toHaveLength(FLOW_OVERVIEW_LIMIT);
    expect(view.functions[0].id).toBe('entry2');
    expect(view.truncated).toBe(true);
  });

  it('lays out a focused level without file groups', async () => {
    const main = fn('main');
    const helper = fn('helper');
    const project = snapshot([main, helper], [edge('main', 'helper')], ['main']);
    const view = getFlowView(project, { entryId: 'main', path: ['main'], focusEntry: true });
    const result = await layoutGraph(project, view.functions, new Set(), { edges: view.edges, groupFiles: false });
    expect(result.nodes.filter((node) => node.type === 'function')).toHaveLength(2);
    expect(result.nodes.some((node) => node.type === 'fileGroup')).toBe(false);
    expect(result.edges).toHaveLength(1);
  });
});
