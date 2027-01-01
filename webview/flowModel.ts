import ELK from 'elkjs/lib/elk.bundled.js';
import type {
  CallSite,
  ControlFlowBranch,
  ControlFlowEvent,
  ControlFlowStep,
  ProjectSnapshot,
  PublicFunction
} from '../src/types';

/** Keep the source outline readable while retaining a way to open the full editor view. */
export const HIGH_LEVEL_FLOW_ITEM_LIMIT = 18;
export const HIGH_LEVEL_FLOW_CALL_LIMIT = 16;

export type HighLevelFlowNodeKind = 'start' | 'decision' | 'action' | 'component' | 'unknown' | 'more' | 'join' | 'end';

export interface HighLevelFlowNode {
  id: string;
  kind: HighLevelFlowNodeKind;
  label: string;
  detail: string;
  line?: number;
  /** The function to select, or the resolved target when a call card is clicked. */
  functionId?: string;
  target?: PublicFunction;
  eventType?: ControlFlowEvent['type'];
  aiGuessed?: boolean;
  conditional?: boolean;
  condition?: string;
  terminates?: boolean;
}

export interface HighLevelFlowEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  dashed?: boolean;
  unknown?: boolean;
  aiGuessed?: boolean;
  branch?: boolean;
  join?: boolean;
}

export interface HighLevelFlowModel {
  root: PublicFunction;
  nodes: HighLevelFlowNode[];
  edges: HighLevelFlowEdge[];
  truncated: boolean;
  omittedCount: number;
  structured?: boolean;
  branchCount?: number;
  /** Invisible edges used only to keep ELK branch lanes vertically aligned. */
  layoutEdges?: HighLevelFlowEdge[];
}

interface OutlineBranch extends ControlFlowBranch {
  items: OutlineItem[];
}

interface OutlineItem {
  node: HighLevelFlowNode;
  branches?: OutlineBranch[];
  line: number;
  column: number;
  endLine: number;
  priority: number;
}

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
}

function callNode(call: CallSite, functionsById: Map<string, PublicFunction>, root: PublicFunction): HighLevelFlowNode {
  const target = call.targetId ? functionsById.get(call.targetId) : undefined;
  if (call.status !== 'resolved' || !target) {
    return {
      id: `call::${call.id}`,
      kind: 'unknown',
      label: call.raw,
      detail: call.reason ?? 'Unresolved · no target assigned',
      line: call.line,
      functionId: root.id,
      conditional: call.possible,
      condition: call.condition
    };
  }
  const isJsx = call.kind === 'jsx';
  return {
    id: `call::${call.id}`,
    kind: isJsx ? 'component' : 'action',
    label: isJsx ? `<${call.raw}>` : target.name,
    detail: `${isJsx ? 'Renders' : 'Calls'} ${target.qualifiedName}`,
    line: call.line,
    functionId: target.id,
    target,
    aiGuessed: call.aiGuessed,
    conditional: call.possible || Boolean(call.condition),
    condition: call.condition
  };
}

function eventNode(event: ControlFlowEvent | ControlFlowStep, root: PublicFunction): HighLevelFlowNode {
  const decision = event.type === 'condition' || event.type === 'loop';
  return {
    id: `control::${event.id}`,
    kind: decision ? 'decision' : 'action',
    label: event.label,
    detail: `Line ${event.line} · ${event.type.replace('-', ' ')}`,
    line: event.line,
    functionId: root.id,
    eventType: event.type,
    conditional: decision,
    terminates: event.type === 'return' || event.type === 'early-return'
  };
}

function fallbackNode(root: PublicFunction): HighLevelFlowNode {
  return {
    id: `root::${root.id}`,
    kind: 'action',
    label: root.name,
    detail: root.signature,
    line: root.startLine,
    functionId: root.id
  };
}

function moreNode(root: PublicFunction, count: number, calls: boolean): HighLevelFlowNode {
  return {
    id: `more::${root.id}`,
    kind: 'more',
    label: `${count} more ${calls ? 'call sites' : 'steps'}`,
    detail: 'Open the function in the editor for the complete source outline.',
    line: root.endLine,
    functionId: root.id
  };
}

function shortLabel(value: string, max = 48): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function inRange(call: CallSite, branch: ControlFlowBranch): boolean {
  return call.line >= branch.startLine && call.line <= branch.endLine;
}

/**
 * Attach call sites to the innermost recognized branch. Calls outside recognized
 * branch ranges stay in the containing sequence, so unsupported syntax is not
 * silently dropped or assigned to a different path.
 */
function materializeSequence(
  steps: ControlFlowStep[],
  calls: CallSite[],
  functionsById: Map<string, PublicFunction>,
  root: PublicFunction
): OutlineItem[] {
  const remaining = new Map(calls.map((call) => [call.id, call]));
  const result: OutlineItem[] = [];

  for (const step of steps) {
    if (step.type === 'start' || step.type === 'end') continue;
    const node = eventNode(step, root);
    if (!step.branches || step.branches.length === 0) {
      result.push({ node, line: step.line, column: step.column, endLine: step.endLine, priority: 0 });
      continue;
    }
    const branches = step.branches.map((branch): OutlineBranch => {
      const branchCalls = [...remaining.values()].filter((call) => inRange(call, branch));
      for (const call of branchCalls) remaining.delete(call.id);
      return {
        ...branch,
        items: materializeSequence(branch.steps, branchCalls, functionsById, root)
      };
    });
    result.push({ node, branches, line: step.line, column: step.column, endLine: step.endLine, priority: 0 });
  }

  const controlLines = new Set(steps.map((step) => step.line));
  for (const call of remaining.values()) {
    result.push({
      node: callNode(call, functionsById, root),
      line: call.line,
      column: call.column ?? 0,
      endLine: call.line,
      // A call in a condition or return expression is evaluated before that
      // control step, rather than becoming a step after the branch.
      priority: controlLines.has(call.line) ? -1 : 1
    });
  }
  return result.sort((a, b) => a.line - b.line || a.priority - b.priority || a.column - b.column || a.node.id.localeCompare(b.node.id));
}

interface GraphBuildResult {
  entries: string[];
  exits: string[];
  terminated: boolean;
  terminalNodes: string[];
}

/** Build branch lanes and explicit merge nodes from the structured outline. */
function buildFlowGraph(items: OutlineItem[], root: PublicFunction): { nodes: HighLevelFlowNode[]; edges: HighLevelFlowEdge[]; layoutEdges: HighLevelFlowEdge[] } {
  const nodes = new Map<string, HighLevelFlowNode>();
  const edges: HighLevelFlowEdge[] = [];
  const layoutEdges: HighLevelFlowEdge[] = [];
  const addLayoutEdge = (source: string, target: string) => {
    layoutEdges.push({ id: `layout-edge::${layoutEdges.length}::${source}->${target}`, source, target });
  };
  const addNode = (node: HighLevelFlowNode) => {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  };
  const connect = (source: string, target: string, options: { label?: string; branch?: boolean; join?: boolean; dashed?: boolean } = {}) => {
    if (source === target) return;
    const sourceNode = nodes.get(source);
    const targetNode = nodes.get(target);
    const aiGuessed = Boolean(sourceNode?.aiGuessed || targetNode?.aiGuessed);
    const unknown = sourceNode?.kind === 'unknown' || targetNode?.kind === 'unknown';
    const conditional = targetNode?.kind !== 'decision' && targetNode?.conditional && Boolean(targetNode.condition);
    const label = options.label ?? (conditional ? shortLabel(targetNode?.condition ?? '') : aiGuessed ? 'AI-reviewed' : undefined);
    edges.push({
      id: `flow-edge::${edges.length}::${source}->${target}`,
      source,
      target,
      ...(label ? { label } : {}),
      dashed: options.dashed ?? Boolean(aiGuessed || unknown || conditional),
      unknown,
      aiGuessed,
      ...(options.branch ? { branch: true } : {}),
      ...(options.join ? { join: true } : {})
    });
  };

  const buildSequence = (sequence: OutlineItem[], branchContext = false): GraphBuildResult => {
    let first: string | undefined;
    let previous: string | undefined;
    let terminated = false;
    const terminalNodes: string[] = [];
    for (const item of sequence) {
      addNode(item.node);
      if (!first) first = item.node.id;
      if (previous) connect(previous, item.node.id);
      if (!item.branches || item.branches.length === 0) {
        previous = item.node.id;
        if (branchContext && item.node.terminates) {
          terminated = true;
          terminalNodes.push(item.node.id);
          previous = undefined;
          break;
        }
        continue;
      }

      const branchExits: Array<{ source: string; label: string }> = [];
      const terminalExits: string[] = [];
      for (const branch of item.branches) {
        const branchResult = buildSequence(branch.items, true);
        if (branchResult.entries.length === 0) {
          if (branchResult.terminated) terminalExits.push(...branchResult.terminalNodes);
          else {
            // An empty recognized branch is a real skip path; connect it directly
            // to the merge instead of inventing an action card.
            branchExits.push({ source: item.node.id, label: branch.label });
          }
          continue;
        }
        for (const entry of branchResult.entries) {
          connect(item.node.id, entry, { label: branch.label, branch: true });
        }
        for (const exit of branchResult.exits) branchExits.push({ source: exit, label: branch.label });
        if (branchResult.terminated) terminalExits.push(...branchResult.terminalNodes);
      }

      if (branchExits.length === 0) {
        // Every recognized path returns or exits; there is no continuation to
        // draw after this branch.
        terminalNodes.push(...terminalExits);
        terminated = true;
        previous = undefined;
        break;
      }
      const join: HighLevelFlowNode = {
        id: `join::${item.node.id}`,
        kind: 'join',
        label: 'continue',
        detail: 'Merge after this branch',
        line: item.node.line,
        functionId: root.id
      };
      addNode(join);
      // These edges are layout hints only. They keep a terminating branch's
      // nodes above the join without becoming a visible continuation path.
      for (const terminal of terminalExits) addLayoutEdge(terminal, join.id);
      for (const exit of branchExits) {
        connect(exit.source, join.id, {
          label: exit.source === item.node.id ? exit.label : undefined,
          branch: true,
          join: true
        });
      }
      previous = join.id;
    }
    return { entries: first ? [first] : [], exits: previous ? [previous] : [], terminated, terminalNodes };
  };

  const start: HighLevelFlowNode = {
    id: `start::${root.id}`,
    kind: 'start',
    label: root.name,
    detail: `${root.file}:${root.startLine}`,
    line: root.startLine,
    functionId: root.id
  };
  const end: HighLevelFlowNode = {
    id: `end::${root.id}`,
    kind: 'end',
    label: 'End of flow',
    detail: `Source outline for ${root.qualifiedName}`,
    line: root.endLine,
    functionId: root.id
  };
  addNode(start);
  addNode(end);
  const body = buildSequence(items);
  if (body.entries.length === 0) connect(start.id, end.id);
  else connect(start.id, body.entries[0]);
  for (const exit of body.exits) connect(exit, end.id);
  const bodyNodes = [...nodes.values()].filter((node) => node.id !== start.id && node.id !== end.id);
  return { nodes: [start, ...bodyNodes, end], edges, layoutEdges };
}

/**
 * Build a bounded outline for one function. Structured parser metadata produces
 * real branch lanes; older snapshots retain the source-ordered linear fallback.
 */
export function buildHighLevelFlow(snapshot: ProjectSnapshot, rootId: string | null): HighLevelFlowModel | undefined {
  const root = rootId ? snapshot.functions.find((fn) => fn.id === rootId) : undefined;
  if (!root) return undefined;
  const functionsById = new Map(snapshot.functions.map((fn) => [fn.id, fn]));
  const allCalls = snapshot.callSites
    .filter((call) => call.sourceFunctionId === root.id)
    .sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0) || a.id.localeCompare(b.id));
  const structured = Array.isArray(root.flowTree);
  let items: OutlineItem[] = [];
  let omittedCount = 0;

  if (structured) {
    const visibleCalls = allCalls.slice(0, HIGH_LEVEL_FLOW_CALL_LIMIT);
    omittedCount = allCalls.length - visibleCalls.length;
    items = materializeSequence((root.flowTree ?? []).filter((step) => step.type !== 'start' && step.type !== 'end'), visibleCalls, functionsById, root);
    if (omittedCount > 0) {
      items.push({
        node: moreNode(root, omittedCount, true),
        line: root.endLine,
        column: root.endColumn,
        endLine: root.endLine,
        priority: 2
      });
    }
  } else {
    const flatItems: OutlineItem[] = [];
    for (const event of root.controlFlow ?? []) {
      if (event.type === 'start' || event.type === 'end') continue;
      flatItems.push({ node: eventNode(event, root), line: event.line, column: event.column, endLine: event.line, priority: 0 });
    }
    for (const call of allCalls) {
      flatItems.push({ node: callNode(call, functionsById, root), line: call.line, column: call.column ?? 0, endLine: call.line, priority: 1 });
    }
    flatItems.sort((a, b) => a.line - b.line || a.column - b.column || a.priority - b.priority || a.node.id.localeCompare(b.node.id));
    omittedCount = Math.max(0, flatItems.length - HIGH_LEVEL_FLOW_ITEM_LIMIT);
    items = flatItems.slice(0, omittedCount > 0 ? HIGH_LEVEL_FLOW_ITEM_LIMIT : flatItems.length);
    if (omittedCount > 0) {
      items.push({ node: moreNode(root, omittedCount, false), line: root.endLine, column: root.endColumn, endLine: root.endLine, priority: 2 });
    }
  }

  if (items.length === 0) {
    items.push({ node: fallbackNode(root), line: root.startLine, column: root.startColumn, endLine: root.startLine, priority: 0 });
  }
  const graph = buildFlowGraph(items, root);
  return {
    root,
    nodes: graph.nodes,
    edges: graph.edges,
    truncated: omittedCount > 0,
    omittedCount,
    structured,
    branchCount: graph.edges.filter((edge) => edge.branch).length,
    layoutEdges: graph.layoutEdges
  };
}

function dimensions(kind: HighLevelFlowNodeKind): { width: number; height: number } {
  switch (kind) {
    case 'start':
    case 'end': return { width: 250, height: 66 };
    case 'decision': return { width: 224, height: 126 };
    case 'unknown': return { width: 292, height: 88 };
    case 'more': return { width: 260, height: 66 };
    case 'join': return { width: 150, height: 48 };
    default: return { width: 300, height: 96 };
  }
}

/** ELK places branch lanes side by side and keeps merge points below them. */
export async function layoutHighLevelFlow(model: HighLevelFlowModel): Promise<HighLevelFlowLayoutNode[]> {
  if (model.nodes.length === 0) return [];
  const elk = new ELK();
  const children: ElkNode[] = model.nodes.map((item) => {
    const { width, height } = dimensions(item.kind);
    return { id: item.id, width, height };
  });
  const graph: ElkGraph = {
    id: 'high-level-flow',
    layoutOptions: {
      'elk.direction': 'DOWN',
      'elk.spacing.nodeNode': '34',
      'elk.layered.spacing.nodeNodeBetweenLayers': '48',
      'elk.padding': '[top=24,left=24,bottom=24,right=24]',
      'elk.edgeRouting': 'ORTHOGONAL'
    },
    children,
    edges: [...model.edges, ...(model.layoutEdges ?? [])].map((edge) => ({ id: edge.id, source: edge.source, target: edge.target }))
  };
  const laidOut = children.length === 1
    ? { ...graph, children: [{ ...children[0], x: 24, y: 24 }] }
    : await elk.layout(graph as any) as ElkGraph;
  const laidChildren = new Map((laidOut.children ?? []).map((child) => [child.id, child]));
  return model.nodes.map((item) => {
    const child = laidChildren.get(item.id);
    const { width, height } = dimensions(item.kind);
    return { item, x: child?.x ?? 24, y: child?.y ?? 24, width, height };
  });
}

export interface HighLevelFlowLayoutNode {
  item: HighLevelFlowNode;
  x: number;
  y: number;
  width: number;
  height: number;
}
