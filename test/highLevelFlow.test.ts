import { describe, expect, it } from 'vitest';
import type { CallSite, ControlFlowEvent, ControlFlowStep, ProjectSnapshot, PublicFunction } from '../src/types';
import {
  HIGH_LEVEL_FLOW_ITEM_LIMIT,
  buildHighLevelFlow,
  layoutHighLevelFlow
} from '../webview/flowModel';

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
    endLine: 20,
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

function event(id: string, type: ControlFlowEvent['type'], line: number, label: string = type): ControlFlowEvent {
  return { id, type, label, line, column: 1 };
}

function call(id: string, line: number, overrides: Partial<CallSite> = {}): CallSite {
  return {
    id,
    sourceFunctionId: 'main',
    file: 'main.ts',
    absolutePath: '/tmp/main.ts',
    line,
    raw: id,
    kind: 'call',
    status: 'resolved',
    ...overrides
  };
}

function snapshot(functions: PublicFunction[], callSites: CallSite[]): ProjectSnapshot {
  return {
    files: [],
    functions,
    edges: [],
    callSites,
    entryPoints: [{ id: 'main', name: 'main', file: 'main.ts', reason: 'test entry', auto: true }],
    libraries: [],
    summary: {
      fileCount: 1,
      functionCount: functions.length,
      callCount: callSites.length,
      resolvedCallCount: callSites.filter((item) => item.status === 'resolved').length,
      unknownCallCount: callSites.filter((item) => item.status === 'unknown').length,
      libraryCount: 0,
      languageCounts: { typescript: functions.length },
      linesOfCode: 20
    },
    issues: [],
    truncated: false,
    generatedAt: 0
  };
}

describe('high-level flow visuals', () => {
  it('creates a guided start, decision, component, unknown, and end outline', () => {
    const root = fn('main', {
      controlFlow: [
        event('start', 'start', 1),
        event('condition', 'condition', 3, 'if ready'),
        event('return', 'return', 8, 'Return result'),
        event('end', 'end', 9)
      ]
    });
    const helper = fn('helper');
    const button = fn('Button', { isComponent: true, kind: 'component' });
    const project = snapshot([root, helper, button], [
      call('helper-call', 4, { raw: 'helper()', targetId: 'helper' }),
      call('button-call', 5, { raw: 'Button', kind: 'jsx', targetId: 'Button' }),
      call('unknown-call', 6, { raw: 'maybe()', status: 'unknown', reason: 'No matching definition was found.' })
    ]);

    const model = buildHighLevelFlow(project, 'main');
    expect(model).toBeDefined();
    expect(model?.nodes.map((node) => node.kind)).toEqual([
      'start', 'decision', 'action', 'component', 'unknown', 'action', 'end'
    ]);
    expect(model?.nodes.find((node) => node.kind === 'component')?.target?.id).toBe('Button');
    expect(model?.nodes.find((node) => node.kind === 'unknown')?.target).toBeUndefined();
    expect(model?.edges).toHaveLength((model?.nodes.length ?? 0) - 1);
    expect(model?.edges.every((edge) => model.nodes.some((node) => node.id === edge.source) && model.nodes.some((node) => node.id === edge.target))).toBe(true);
  });

  it('keeps accepted AI relationships labelled and dashed without changing static facts', () => {
    const root = fn('main');
    const helper = fn('helper');
    const project = snapshot([root, helper], [
      call('reviewed-call', 2, { raw: 'helper()', targetId: 'helper', aiGuessed: true })
    ]);
    const model = buildHighLevelFlow(project, 'main');
    const reviewed = model?.nodes.find((node) => node.aiGuessed);
    const incoming = model?.edges.find((edge) => edge.target === reviewed?.id);
    expect(reviewed?.label).toBe('helper');
    expect(incoming?.aiGuessed).toBe(true);
    expect(incoming?.dashed).toBe(true);
    expect(incoming?.label).toBe('AI-reviewed');
  });

  it('bounds long outlines while preserving start and end', () => {
    const events = [
      event('start', 'start', 1),
      ...Array.from({ length: HIGH_LEVEL_FLOW_ITEM_LIMIT + 5 }, (_, index) => event(`condition-${index}`, 'condition', index + 2)),
      event('end', 'end', 100)
    ];
    const model = buildHighLevelFlow(snapshot([fn('main', { controlFlow: events })], []), 'main');
    expect(model?.truncated).toBe(true);
    expect(model?.omittedCount).toBeGreaterThan(0);
    expect(model?.nodes[0].kind).toBe('start');
    expect(model?.nodes[model.nodes.length - 1].kind).toBe('end');
    expect(model?.nodes.some((node) => node.kind === 'more')).toBe(true);
    expect(model?.nodes.length).toBeLessThanOrEqual(HIGH_LEVEL_FLOW_ITEM_LIMIT + 3);
  });

  it('renders recognized then/else bodies as separate branch lanes with a join', async () => {
    const flowTree: ControlFlowStep[] = [{
      id: 'flow-if', type: 'condition', label: 'if ready', line: 2, column: 1, endLine: 6, endColumn: 1,
      branches: [
        { id: 'then', kind: 'then', label: 'then', startLine: 3, endLine: 3, steps: [] },
        { id: 'else', kind: 'else', label: 'else', startLine: 5, endLine: 5, steps: [] }
      ]
    }];
    const root = fn('main', { flowTree });
    const helper = fn('helper');
    const button = fn('Button', { isComponent: true, kind: 'component' });
    const project = snapshot([root, helper, button], [
      call('then-call', 3, { raw: 'helper()', targetId: 'helper' }),
      call('else-call', 5, { raw: 'Button', kind: 'jsx', targetId: 'Button' })
    ]);
    const model = buildHighLevelFlow(project, 'main');
    expect(model?.structured).toBe(true);
    expect(model?.nodes.some((node) => node.kind === 'decision')).toBe(true);
    expect(model?.nodes.some((node) => node.kind === 'join')).toBe(true);
    expect(model?.edges.some((edge) => edge.label === 'then' && edge.branch)).toBe(true);
    expect(model?.edges.some((edge) => edge.label === 'else' && edge.branch)).toBe(true);
    const thenCall = model?.nodes.find((node) => node.id === 'call::then-call');
    const elseCall = model?.nodes.find((node) => node.id === 'call::else-call');
    expect(thenCall?.target?.id).toBe('helper');
    expect(elseCall?.target?.id).toBe('Button');
    const layout = await layoutHighLevelFlow(model!);
    const thenLayout = layout.find((node) => node.item.id === 'call::then-call');
    const elseLayout = layout.find((node) => node.item.id === 'call::else-call');
    expect(thenLayout && elseLayout && thenLayout.x !== elseLayout.x).toBe(true);
  });

  it('places expression calls before control steps and does not join early returns', () => {
    const flowTree: ControlFlowStep[] = [
      {
        id: 'flow-if', type: 'condition', label: 'if helper()', line: 2, column: 1, endLine: 3, endColumn: 1,
        branches: [
          {
            id: 'then', kind: 'then', label: 'then', startLine: 3, endLine: 3,
            steps: [{ id: 'flow-return', type: 'early-return', label: 'Early return', line: 3, column: 1, endLine: 3, endColumn: 1 }]
          },
          { id: 'else', kind: 'else', label: 'else', startLine: 3, endLine: 3, steps: [] }
        ]
      },
      { id: 'flow-after', type: 'return', label: 'Return', line: 4, column: 1, endLine: 4, endColumn: 1 }
    ];
    const root = fn('main', { flowTree });
    const helper = fn('helper');
    const project = snapshot([root, helper], [
      call('condition-call', 2, { raw: 'helper()', targetId: 'helper' }),
      call('then-call', 3, { raw: 'helper()', targetId: 'helper' })
    ]);
    const model = buildHighLevelFlow(project, 'main');
    const decision = model?.nodes.find((node) => node.kind === 'decision');
    const earlyReturn = model?.nodes.find((node) => node.eventType === 'early-return');
    const join = model?.nodes.find((node) => node.kind === 'join');
    expect(model?.edges.some((edge) => edge.source === 'call::condition-call' && edge.target === decision?.id)).toBe(true);
    expect(model?.edges.some((edge) => edge.source === 'call::then-call' && edge.target === earlyReturn?.id)).toBe(true);
    expect(model?.edges.some((edge) => edge.source === earlyReturn?.id && edge.target === join?.id)).toBe(false);
  });

  it('lays out nodes vertically without overlapping positions', async () => {
    const model = buildHighLevelFlow(snapshot([fn('main')], []), 'main');
    expect(model).toBeDefined();
    const layout = await layoutHighLevelFlow(model!);
    expect(layout).toHaveLength(3);
    for (let index = 1; index < layout.length; index += 1) {
      expect(layout[index].y).toBeGreaterThan(layout[index - 1].y);
    }
    expect(layout.every((node) => node.width > 0 && node.height > 0)).toBe(true);
  });
});
