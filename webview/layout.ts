import ELK from 'elkjs/lib/elk.bundled.js';
import type { Edge, Node } from '@xyflow/react';
import type { GraphEdge, ProjectSnapshot, PublicFunction } from '../src/types';

interface ElkNode {
  id: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
}
interface ElkEdge { id: string; source: string; target: string }
interface ElkGraph {
  id: string;
  layoutOptions: Record<string, string>;
  children: ElkNode[];
  edges: ElkEdge[];
  width?: number;
  height?: number;
}

export interface LayoutResult {
  nodes: Node[];
  edges: Edge[];
}

export interface GraphLayoutOptions {
  /** Restrict layout and edges to the current flow level. */
  edges?: GraphEdge[];
  /** Full graph uses file groups; focused flow views do not. */
  groupFiles?: boolean;
}

const FUNCTION_WIDTH = 224;
const FUNCTION_HEIGHT = 88;
const UNKNOWN_WIDTH = 184;
const UNKNOWN_HEIGHT = 62;
const GROUP_GAP = 34;

let sharedElk: InstanceType<typeof ELK> | undefined;
function getElk(): InstanceType<typeof ELK> {
  if (!sharedElk) {
    sharedElk = new ELK();
  }
  return sharedElk;
}

function flowEdge(edge: GraphEdge): Edge {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: 'smoothstep',
    label: edge.kind === 'render' ? edge.label : undefined,
    labelStyle: edge.kind === 'render' ? { fill: 'var(--vscode-descriptionForeground)', fontSize: 11, fontWeight: 600 } : undefined,
    labelBgStyle: edge.kind === 'render' ? { fill: 'var(--vscode-editor-background)' } : undefined,
    labelBgPadding: edge.kind === 'render' ? [6, 3] : undefined,
    style: {
      stroke: edge.unknown ? 'var(--vscode-descriptionForeground)' : edge.aiGuessed ? 'var(--vscode-charts-purple, #b180d7)' : edge.kind === 'render' ? 'var(--vscode-charts-green, #89d185)' : 'var(--vscode-textLink-foreground)',
      strokeWidth: edge.aiGuessed ? 1.8 : 1.4,
      strokeDasharray: edge.dashed ? '7 5' : undefined
    },
    animated: Boolean(edge.aiGuessed),
    data: { unknown: edge.unknown, aiGuessed: edge.aiGuessed }
  };
}

function unknownNode(edge: GraphEdge): { id: string; raw: string } {
  return {
    id: edge.target,
    raw: edge.label?.replace(/^\?\s*/, '') ?? edge.target.replace(/^unknown::/, '')
  };
}

/** Lay out only the current flow level, without file-group overhead. */
async function layoutFocusedGraph(functions: PublicFunction[], edges: GraphEdge[]): Promise<LayoutResult> {
  if (functions.length === 0) return { nodes: [], edges: [] };

  const functionIds = new Set(functions.map((fn) => fn.id));
  const unknownNodes = new Map<string, { id: string; raw: string }>();
  for (const edge of edges) {
    if (edge.unknown && functionIds.has(edge.source) && edge.target.startsWith('unknown::') && !unknownNodes.has(edge.target)) {
      unknownNodes.set(edge.target, unknownNode(edge));
    }
  }

  const children: ElkNode[] = [
    ...functions.map((fn) => ({ id: fn.id, width: FUNCTION_WIDTH, height: FUNCTION_HEIGHT })),
    ...[...unknownNodes.values()].map((node) => ({ id: node.id, width: UNKNOWN_WIDTH, height: UNKNOWN_HEIGHT }))
  ];
  const childIds = new Set(children.map((child) => child.id));
  const visibleEdges = edges.filter((edge) => childIds.has(edge.source) && childIds.has(edge.target));
  const internalEdges: ElkEdge[] = visibleEdges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target }));
  const elk = getElk();
  const graph: ElkGraph = {
    id: 'focused-flow',
    layoutOptions: {
      'elk.direction': 'DOWN',
      'elk.spacing.nodeNode': '28',
      'elk.layered.spacing.nodeNodeBetweenLayers': '42',
      'elk.padding': '[top=18,left=18,bottom=18,right=18]'
    },
    children,
    edges: internalEdges
  };
  // Avoid invoking the layout engine for the common single-card case.
  const laidOut = children.length === 1
    ? { ...graph, children: [{ ...children[0], x: 18, y: 18 }] }
    : await elk.layout(graph as any) as ElkGraph;
  const laidChildren = new Map((laidOut.children ?? []).map((child) => [child.id, child]));
  const nodes: Node[] = functions.map((fn) => {
    const child = laidChildren.get(fn.id);
    return {
      id: fn.id,
      type: 'function',
      position: { x: child?.x ?? 18, y: child?.y ?? 18 },
      data: { function: fn },
      style: { width: FUNCTION_WIDTH, height: FUNCTION_HEIGHT }
    };
  });
  for (const unknown of unknownNodes.values()) {
    const child = laidChildren.get(unknown.id);
    nodes.push({
      id: unknown.id,
      type: 'unknown',
      position: { x: child?.x ?? 18, y: child?.y ?? 18 },
      data: { raw: unknown.raw },
      style: { width: UNKNOWN_WIDTH, height: UNKNOWN_HEIGHT }
    });
  }
  return { nodes, edges: visibleEdges.map(flowEdge) };
}

/**
 * Lay out each file card independently for the opt-in full graph, then stack
 * the cards top-to-bottom. Focused flow views use layoutFocusedGraph instead.
 */
export async function layoutGraph(
  snapshot: ProjectSnapshot,
  functions: PublicFunction[],
  collapsedFiles: ReadonlySet<string>,
  options: GraphLayoutOptions = {}
): Promise<LayoutResult> {
  const sourceEdges = options.edges ?? snapshot.edges;
  if ((options.groupFiles ?? true) === false) {
    return layoutFocusedGraph(functions, sourceEdges);
  }

  const elk = getElk();
  const functionsByFile = new Map<string, PublicFunction[]>();
  for (const fn of functions) {
    const fileFunctions = functionsByFile.get(fn.file) ?? [];
    fileFunctions.push(fn);
    functionsByFile.set(fn.file, fileFunctions);
  }
  const files = [...functionsByFile.keys()].sort();
  const nodes: Node[] = [];
  const visibleFunctionIds = new Set<string>();
  const visibleUnknownIds = new Set<string>();

  // Lay out independent file groups in parallel before stacking them vertically.
  const prepared = await Promise.all(files.map(async (file) => {
    const fileFunctions = functionsByFile.get(file) ?? [];
    const collapsed = collapsedFiles.has(file);
    const groupId = `file::${file}`;
    if (collapsed) {
      return { file, fileFunctions, collapsed: true as const, groupId };
    }
    const visibleIds = new Set(fileFunctions.map((fn) => fn.id));
    const unknownNodes = new Map<string, { id: string; raw: string }>();
    for (const edge of sourceEdges) {
      if (edge.unknown && visibleIds.has(edge.source) && edge.target.startsWith('unknown::') && !unknownNodes.has(edge.target)) {
        unknownNodes.set(edge.target, unknownNode(edge));
      }
    }
    const children: ElkNode[] = [
      ...fileFunctions.map((fn) => ({ id: fn.id, width: FUNCTION_WIDTH, height: FUNCTION_HEIGHT })),
      ...[...unknownNodes.values()].map((node) => ({ id: node.id, width: UNKNOWN_WIDTH, height: UNKNOWN_HEIGHT }))
    ];
    const childIds = new Set(children.map((child) => child.id));
    const internalEdges: ElkEdge[] = sourceEdges
      .filter((edge) => childIds.has(edge.source) && childIds.has(edge.target))
      .map((edge) => ({ id: edge.id, source: edge.source, target: edge.target }));
    const graph: ElkGraph = {
      id: groupId,
      layoutOptions: {
        'elk.direction': 'DOWN',
        'elk.spacing.nodeNode': '28',
        'elk.layered.spacing.nodeNodeBetweenLayers': '42',
        'elk.padding': '[top=54,left=18,bottom=18,right=18]'
      },
      children,
      edges: internalEdges
    };
    const laidOut = await elk.layout(graph as any) as ElkGraph;
    return { file, fileFunctions, collapsed: false as const, groupId, unknownNodes, laidOut };
  }));

  let offset = 0;
  for (const item of prepared) {
    if (item.collapsed) {
      nodes.push({
        id: item.groupId,
        type: 'fileGroup',
        position: { x: 0, y: offset },
        data: { label: item.file, count: item.fileFunctions.length, collapsed: true, file: item.file },
        style: { width: 300, height: 62 },
        draggable: false,
        selectable: false
      });
      offset += 62 + GROUP_GAP;
      continue;
    }
    const laidChildren = new Map((item.laidOut.children ?? []).map((child) => [child.id, child]));
    const groupWidth = Math.max(300, (item.laidOut.width ?? 300));
    const groupHeight = Math.max(62, (item.laidOut.height ?? 62));
    nodes.push({
      id: item.groupId,
      type: 'fileGroup',
      position: { x: 0, y: offset },
      data: { label: item.file, count: item.fileFunctions.length, collapsed: false, file: item.file },
      style: { width: groupWidth, height: groupHeight },
      draggable: false,
      selectable: false
    });
    for (const fn of item.fileFunctions) {
      visibleFunctionIds.add(fn.id);
      const child = laidChildren.get(fn.id);
      nodes.push({
        id: fn.id,
        type: 'function',
        parentId: item.groupId,
        position: { x: child?.x ?? 18, y: child?.y ?? 54 },
        data: { function: fn },
        style: { width: FUNCTION_WIDTH, height: FUNCTION_HEIGHT }
      });
    }
    for (const unknown of item.unknownNodes.values()) {
      visibleUnknownIds.add(unknown.id);
      const child = laidChildren.get(unknown.id);
      nodes.push({
        id: unknown.id,
        type: 'unknown',
        parentId: item.groupId,
        position: { x: child?.x ?? 18, y: child?.y ?? 54 },
        data: { raw: unknown.raw },
        style: { width: UNKNOWN_WIDTH, height: UNKNOWN_HEIGHT }
      });
    }
    offset += groupHeight + GROUP_GAP;
  }
  const edges = sourceEdges
    .filter((edge) => visibleFunctionIds.has(edge.source)
      && (visibleFunctionIds.has(edge.target) || visibleUnknownIds.has(edge.target)))
    .map(flowEdge);
  return { nodes, edges };
}

/** Return all functions reachable from an entry, using an adjacency list. */
export function reachableFunctionIds(snapshot: ProjectSnapshot, entryId: string | null): Set<string> {
  const functionIds = new Set(snapshot.functions.map((fn) => fn.id));
  if (!entryId) return functionIds;
  if (!functionIds.has(entryId)) return new Set();

  const outgoing = new Map<string, string[]>();
  for (const edge of snapshot.edges) {
    if (edge.unknown || !functionIds.has(edge.source) || !functionIds.has(edge.target)) continue;
    const targets = outgoing.get(edge.source) ?? [];
    targets.push(edge.target);
    outgoing.set(edge.source, targets);
  }

  const reachable = new Set<string>([entryId]);
  const queue = [entryId];
  for (let index = 0; index < queue.length; index += 1) {
    for (const target of outgoing.get(queue[index]) ?? []) {
      if (!reachable.has(target)) {
        reachable.add(target);
        queue.push(target);
      }
    }
  }
  return reachable;
}
