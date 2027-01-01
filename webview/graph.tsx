import { useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react';
import type { GraphEdge, ProjectSnapshot, PublicFunction } from '../src/types';
import { layoutGraph, type LayoutResult } from './layout';

interface FunctionFlowData {
  function: PublicFunction;
  selected?: boolean;
  cursor?: boolean;
  entry?: boolean;
  dimmed?: boolean;
  hint?: string;
}
interface FileGroupData {
  label: string;
  count: number;
  collapsed: boolean;
  file: string;
  onToggle?: () => void;
}

export function FunctionFlowNode({ data }: NodeProps) {
  const item = data as unknown as FunctionFlowData;
  const fn = item.function;
  const classes = [
    'function-flow-card',
    item.selected ? 'is-selected' : '',
    item.cursor ? 'is-cursor' : '',
    item.entry ? 'is-entry' : '',
    item.dimmed ? 'is-dimmed' : ''
  ].filter(Boolean).join(' ');
  return (
    <div className={classes} title={fn.signature}>
      <Handle type="target" position={Position.Top} />
      <div className="function-flow-title">
        <span className="function-kind-dot" />
        <strong>{fn.name}</strong>
        {fn.isComponent ? <span className="tiny-badge">component</span> : null}
      </div>
      <div className="function-flow-file">{fn.file}:{fn.startLine}</div>
      <span className="function-flow-hint">{item.hint ?? 'View direct calls →'}</span>
      {item.entry ? <span className="entry-ribbon">entry</span> : null}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

export function UnknownFlowNode({ data }: NodeProps) {
  const item = data as unknown as { raw: string };
  return (
    <div className="unknown-flow-card">
      <Handle type="target" position={Position.Top} />
      <strong>? {item.raw}</strong>
      <span>unresolved</span>
    </div>
  );
}

export function FileGroupFlowNode({ data }: NodeProps) {
  const item = data as unknown as FileGroupData;
  return (
    <div className="file-group-header">
      <div>
        <strong>{item.label}</strong>
        <span>{item.count} {item.count === 1 ? 'function' : 'functions'}</span>
      </div>
      <button
        type="button"
        className="icon-button file-toggle"
        aria-label={item.collapsed ? `Expand ${item.label}` : `Collapse ${item.label}`}
        onClick={(event) => {
          event.stopPropagation();
          item.onToggle?.();
        }}
      >
        {item.collapsed ? '+' : '−'}
      </button>
    </div>
  );
}

const nodeTypes = { function: FunctionFlowNode, unknown: UnknownFlowNode, fileGroup: FileGroupFlowNode };

export type GraphMode = 'components' | 'flow' | 'full';

export interface GraphCanvasProps {
  snapshot: ProjectSnapshot;
  functions: PublicFunction[];
  edges?: GraphEdge[];
  mode: GraphMode;
  selectedId: string | null;
  cursorId: string | null;
  entryId: string | null;
  search: string;
  collapsedFiles: ReadonlySet<string>;
  onSelect: (fn: PublicFunction) => void;
  onToggleFile: (file: string) => void;
}

function matches(fn: PublicFunction, search: string): boolean {
  const query = search.trim().toLowerCase();
  if (!query) return true;
  return [fn.name, fn.qualifiedName, fn.file, fn.signature, fn.description]
    .some((value) => value.toLowerCase().includes(query));
}

function FlowCanvas({ layout, selectedId, cursorId, entryId, search, onSelect, onToggleFile, minZoom, mode }: {
  layout: LayoutResult;
  selectedId: string | null;
  cursorId: string | null;
  entryId: string | null;
  search: string;
  onSelect: (fn: PublicFunction) => void;
  onToggleFile: (file: string) => void;
  minZoom: number;
  mode: GraphMode;
}) {
  const { fitView } = useReactFlow();
  const nodes = useMemo(() => layout.nodes.map((node): Node => {
    if (node.type === 'function') {
      const fn = (node.data as unknown as FunctionFlowData).function;
      return {
        ...node,
        data: {
          ...node.data,
          selected: fn.id === selectedId,
          cursor: fn.id === cursorId,
          entry: fn.id === entryId,
          dimmed: !matches(fn, search),
          hint: mode === 'components' ? 'View rendered components →' : 'View direct calls →'
        }
      };
    }
    if (node.type === 'fileGroup') {
      const group = node.data as unknown as FileGroupData;
      return { ...node, data: { ...node.data, onToggle: () => onToggleFile(group.file) } };
    }
    return node;
  }), [layout, selectedId, cursorId, entryId, search, onToggleFile, mode]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void fitView({ padding: 0.12, duration: 180 }); }, 40);
    return () => window.clearTimeout(timer);
  }, [layout, fitView]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={layout.edges as Edge[]}
      nodeTypes={nodeTypes}
      fitView
      minZoom={minZoom}
      maxZoom={2.2}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable
      panOnScroll
      zoomOnScroll
      onlyRenderVisibleElements
      onNodeClick={(_, node) => {
        const fn = (node.data as unknown as FunctionFlowData).function;
        if (fn) onSelect(fn);
      }}
      className="codemap-flow"
    >
      <Background gap={28} size={1} color="var(--vscode-editorWidget-border)" />
      <Controls showInteractive={false} position="bottom-right" />
    </ReactFlow>
  );
}

export function GraphCanvas(props: GraphCanvasProps) {
  const [layout, setLayout] = useState<LayoutResult>({ nodes: [], edges: [] });
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const { snapshot, functions, edges, mode, collapsedFiles } = props;

  useEffect(() => {
    let cancelled = false;
    setLayoutError(null);
    setLayout({ nodes: [], edges: [] });
    if (functions.length === 0) {
      return () => { cancelled = true; };
    }
    void layoutGraph(snapshot, functions, collapsedFiles, { edges, groupFiles: mode === 'full' })
      .then((result) => { if (!cancelled) setLayout(result); })
      .catch((error: unknown) => { if (!cancelled) setLayoutError((error as Error).message); });
    return () => { cancelled = true; };
  }, [snapshot, functions, edges, mode, collapsedFiles]);

  if (layoutError) {
    return <div className="error-state">Graph layout failed: {layoutError}</div>;
  }
  if (functions.length === 0) {
    return <div className="empty-state"><h3>No functions in this view</h3><p>Choose another entry point or return to the main-flow overview.</p></div>;
  }
  return (
    <FlowCanvas
      layout={layout}
      selectedId={props.selectedId}
      cursorId={props.cursorId}
      entryId={props.entryId}
      search={props.search}
      onSelect={props.onSelect}
      onToggleFile={props.onToggleFile}
      minZoom={mode === 'full' ? 0.12 : 0.45}
      mode={mode}
    />
  );
}
