import { useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react';
import type { ProjectSnapshot, PublicFunction } from '../src/types';
import {
  buildHighLevelFlow,
  layoutHighLevelFlow,
  type HighLevelFlowLayoutNode,
  type HighLevelFlowNode,
  type HighLevelFlowModel
} from './flowModel';

interface FlowNodeData {
  item: HighLevelFlowNode;
  selected: boolean;
  cursor: boolean;
  dimmed: boolean;
}

function FlowHandles() {
  return <><Handle type="target" position={Position.Top} /><Handle type="source" position={Position.Bottom} /></>;
}

function nodeIcon(item: HighLevelFlowNode): string {
  switch (item.kind) {
    case 'start': return '▶';
    case 'end': return '✓';
    case 'component': return '</>';
    case 'unknown': return '?';
    case 'more': return '…';
    case 'decision': return '◇';
    case 'join': return '↪';
    default: return item.eventType === 'async' || item.eventType === 'await' ? '↻' : item.eventType === 'return' || item.eventType === 'early-return' ? '↩' : '•';
  }
}

function nodeKicker(item: HighLevelFlowNode): string {
  switch (item.kind) {
    case 'start': return 'Start here';
    case 'end': return 'End';
    case 'component': return 'Component';
    case 'unknown': return 'Unresolved';
    case 'more': return 'More steps';
    case 'join': return 'Continue';
    default: return item.eventType ? item.eventType.replace('-', ' ') : 'Action';
  }
}

function HighLevelFlowNodeView({ data }: NodeProps) {
  const flowData = data as unknown as FlowNodeData;
  const item = flowData.item;
  const selected = flowData.selected;
  const cursor = flowData.cursor;
  const dimmed = flowData.dimmed;
  const classes = [
    'high-level-flow-node',
    `high-level-${item.kind}`,
    selected ? 'is-selected' : '',
    cursor ? 'is-cursor' : '',
    dimmed ? 'is-dimmed' : ''
  ].filter(Boolean).join(' ');
  const fullTitle = `${item.label}\n${item.detail}`;

  return (
    <div className={classes} title={fullTitle}>
      <FlowHandles />
      {item.kind === 'decision' ? (
        <div className="high-level-decision-shape">
          <svg viewBox="0 0 224 126" aria-hidden="true">
            <polygon points="112,3 221,63 112,123 3,63" />
          </svg>
          <div className="high-level-decision-copy">
            <span>Decision point</span>
            <strong>{item.label}</strong>
            <small>line {item.line ?? '—'}</small>
          </div>
        </div>
      ) : (
        <>
          <span className="high-level-node-icon" aria-hidden="true">{nodeIcon(item)}</span>
          <div className="high-level-node-copy">
            <span className="high-level-node-kicker">{nodeKicker(item)}</span>
            <strong>{item.label}</strong>
            <small>{item.detail}</small>
            <span className="high-level-node-badges">
              {item.aiGuessed ? <span className="high-level-badge is-ai">AI-reviewed</span> : null}
              {item.conditional ? <span className="high-level-badge is-conditional">conditional</span> : null}
              {item.kind === 'unknown' ? <span className="high-level-badge is-unknown">no target</span> : null}
            </span>
          </div>
          {item.id.startsWith('call::') && item.target ? <span className="high-level-node-explore">Explore →</span> : null}
        </>
      )}
    </div>
  );
}

const nodeTypes = {
  start: HighLevelFlowNodeView,
  decision: HighLevelFlowNodeView,
  action: HighLevelFlowNodeView,
  component: HighLevelFlowNodeView,
  unknown: HighLevelFlowNodeView,
  more: HighLevelFlowNodeView,
  join: HighLevelFlowNodeView,
  end: HighLevelFlowNodeView
};

function matchesSearch(item: HighLevelFlowNode, search: string): boolean {
  const query = search.trim().toLowerCase();
  if (!query) return true;
  return [item.label, item.detail, item.target?.qualifiedName, item.target?.file]
    .filter(Boolean)
    .some((value) => value?.toLowerCase().includes(query));
}

function flowEdges(model: HighLevelFlowModel): Edge[] {
  return model.edges.map((edge) => {
    const target = model.nodes.find((node) => node.id === edge.target);
    const color = edge.unknown
      ? 'var(--vscode-descriptionForeground)'
      : edge.aiGuessed
        ? 'var(--vscode-charts-purple, #b180d7)'
        : edge.branch || target?.kind === 'decision'
          ? 'var(--vscode-charts-blue, #75beff)'
          : edge.join
            ? 'var(--vscode-descriptionForeground)'
            : 'var(--vscode-textLink-foreground)';
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      type: 'smoothstep',
      label: edge.label,
      labelStyle: { fill: 'var(--vscode-descriptionForeground)', fontSize: 10, fontWeight: 600 },
      labelBgStyle: { fill: 'var(--vscode-editor-background)' },
      labelBgPadding: [6, 3],
      style: {
        stroke: color,
        strokeWidth: edge.aiGuessed ? 2 : edge.branch ? 1.8 : 1.5,
        strokeDasharray: edge.unknown ? '3 5' : edge.dashed ? '7 5' : undefined
      },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 15, height: 15 }
    };
  });
}

export function HighLevelFlow({ snapshot, rootId, selectedId, cursorId, search, onSelect, onDrillDown, onJump }: {
  snapshot: ProjectSnapshot;
  rootId: string | null;
  selectedId: string | null;
  cursorId: string | null;
  search: string;
  onSelect: (fn: PublicFunction) => void;
  onDrillDown: (fn: PublicFunction) => void;
  onJump: (fn: PublicFunction) => void;
}) {
  const model = useMemo(() => buildHighLevelFlow(snapshot, rootId), [snapshot, rootId]);
  const edges = useMemo(() => model ? flowEdges(model) : [], [model]);
  const [layout, setLayout] = useState<HighLevelFlowLayoutNode[]>([]);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const { fitView } = useReactFlow();

  useEffect(() => {
    let cancelled = false;
    setLayoutError(null);
    setLayout([]);
    if (!model) return () => { cancelled = true; };
    void layoutHighLevelFlow(model)
      .then((result) => { if (!cancelled) setLayout(result); })
      .catch((error: unknown) => { if (!cancelled) setLayoutError((error as Error).message); });
    return () => { cancelled = true; };
  }, [model]);

  useEffect(() => {
    if (!model || layout.length === 0) return;
    const timer = window.setTimeout(() => {
      // Fit the beginning of a long outline at a useful zoom. React Flow's
      // Fit all control remains available for the complete graph.
      const visibleNodes = layout.length > 8 ? layout.slice(0, 6).map((node) => ({ id: node.item.id })) : undefined;
      void fitView({
        ...(visibleNodes ? { nodes: visibleNodes } : {}),
        padding: 0.14,
        duration: 180,
        maxZoom: 1.15
      });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [layout, fitView, model, fullscreen]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFullscreen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [fullscreen]);

  if (!model) {
    return <section className="card empty-state"><h2>Choose an entry point</h2><p>Select a function to see its start, decisions, calls, and components in a readable flow.</p></section>;
  }

  const nodes = layout.map((layoutNode): Node => ({
    id: layoutNode.item.id,
    type: layoutNode.item.kind,
    position: { x: layoutNode.x, y: layoutNode.y },
    data: {
      item: layoutNode.item,
      selected: layoutNode.item.id === `start::${selectedId}` || (layoutNode.item.id.startsWith('call::') && layoutNode.item.functionId === selectedId),
      cursor: layoutNode.item.id === `start::${cursorId}` || (layoutNode.item.id.startsWith('call::') && layoutNode.item.functionId === cursorId),
      dimmed: !matchesSearch(layoutNode.item, search)
    } satisfies FlowNodeData,
    style: { width: layoutNode.width, height: layoutNode.height }
  }));
  const entry = snapshot.entryPoints.find((candidate) => candidate.id === model.root.id);

  return (
    <section className={`card high-level-flow-view${fullscreen ? ' is-fullscreen' : ''}`} aria-label={`High-level flow for ${model.root.qualifiedName}`}>
      <div className="high-level-flow-header">
        <div>
          <div className="eyebrow">Static source outline</div>
          <h2>High-level flow</h2>
          <p>Start at <strong>{model.root.qualifiedName}</strong>. Follow the branch lanes to see decisions, calls, and components.</p>
        </div>
        <div className="high-level-flow-actions">
          <button type="button" className="secondary-button" aria-pressed={fullscreen} onClick={() => setFullscreen((current) => !current)}>{fullscreen ? 'Exit fullscreen' : 'Fullscreen'}</button>
          <button type="button" className="secondary-button" onClick={() => onJump(model.root)}>Open entry</button>
        </div>
      </div>
      <div className="high-level-flow-meta">
        <span className="badge">{model.root.file}:{model.root.startLine}</span>
        {entry?.auto ? <span className="badge is-entry">auto entry</span> : null}
        <span className="muted">{model.nodes.length} visual nodes · {model.branchCount ? `${model.branchCount} branch connections · ` : ''}{snapshot.callSites.filter((call) => call.sourceFunctionId === model.root.id).length} call sites</span>
      </div>
      <div className="high-level-flow-legend" aria-label="Flow legend">
        <span><i className="legend-start" />start / end</span>
        <span><i className="legend-decision" />decision point</span>
        <span><i className="legend-component" />component</span>
        <span><i className="legend-join" />join</span>
        <span><i className="legend-line ai" />AI-reviewed</span>
        <span><i className="legend-line unknown" />unresolved</span>
      </div>
      <div className="high-level-flow-canvas">
        {layoutError ? <div className="error-state">Flow layout failed: {layoutError}</div> : layout.length === 0 ? <div className="high-level-flow-loading">Laying out branch lanes…</div> : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            fitView={false}
            defaultViewport={{ x: 0, y: 0, zoom: 0.9 }}
            minZoom={0.35}
            maxZoom={1.8}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable
            panOnScroll
            zoomOnScroll
            onlyRenderVisibleElements
            onNodeClick={(_, node) => {
              const item = (node.data as unknown as FlowNodeData).item;
              const fn = item.target ?? (item.functionId ? snapshot.functions.find((candidate) => candidate.id === item.functionId) : undefined);
              if (!fn) return;
              if (item.id.startsWith('call::') && item.target) onDrillDown(fn);
              else onSelect(fn);
            }}
            className="high-level-react-flow"
          >
            <Background gap={24} size={1} color="var(--vscode-editorWidget-border)" />
            <Controls showInteractive={false} position="bottom-right" />
          </ReactFlow>
        )}
      </div>
      <p className="high-level-flow-note">
        {model.structured
          ? 'Branch lanes come from recognized if, loop, and try bodies. Unsupported paths remain available in the editor rather than being guessed.'
          : 'Source-ordered outline, not a fully expanded control-flow graph. Open the entry for the complete branch logic.'}
      </p>
      {model.truncated ? <div className="flow-limit-note">{model.omittedCount} additional {model.structured ? 'call sites' : 'steps'} hidden to keep this view readable. Open the entry to see everything.</div> : null}
    </section>
  );
}
