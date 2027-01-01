import { useEffect, useMemo, useState } from 'react';
import type { ProjectSnapshot, PublicFunction } from '../src/types';
import {
  COMPONENT_VIEW_LIMIT,
  getComponentRelations,
  type ComponentRelation,
  type ComponentRelationIndex
} from './components';

const MAX_TREE_NODES = 80;
const MAX_TREE_DEPTH = 8;

interface TreeNodeData {
  fn: PublicFunction;
  relation?: ComponentRelation;
  relations: ComponentRelation[];
  expanded: boolean;
  unresolvedCount: number;
  children: TreeNodeData[];
  cycle: boolean;
}

interface TreeData {
  root: TreeNodeData;
  truncated: boolean;
}

function byFileAndName(a: PublicFunction, b: PublicFunction): number {
  return a.file.localeCompare(b.file) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

function matches(fn: PublicFunction, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [fn.name, fn.qualifiedName, fn.file, fn.signature, fn.description]
    .some((value) => value.toLowerCase().includes(normalized));
}

function formatNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

function relationSummary(node: TreeNodeData): string {
  if (node.cycle) return `Cycle back to ${node.fn.name}; expand another branch instead.`;
  if (node.relations.length === 0) return 'No resolvable component children.';
  const names = node.relations.slice(0, 3).map((relation) => relation.target.name);
  const remaining = node.relations.length - names.length;
  return `renders ${formatNames(names)}${remaining > 0 ? ` and ${remaining} more` : ''}`;
}

function buildTree(root: PublicFunction, index: ComponentRelationIndex, expanded: ReadonlySet<string>): TreeData {
  const budget = { count: 0, truncated: false };
  const build = (
    fn: PublicFunction,
    relation: ComponentRelation | undefined,
    ancestors: ReadonlySet<string>,
    depth: number
  ): TreeNodeData | undefined => {
    if (budget.count >= MAX_TREE_NODES) {
      budget.truncated = true;
      return undefined;
    }
    budget.count += 1;
    const cycle = ancestors.has(fn.id);
    const relations = [...(index.bySource.get(fn.id) ?? [])]
      .sort((a, b) => byFileAndName(a.target, b.target));
    if (relations.length > COMPONENT_VIEW_LIMIT) budget.truncated = true;
    const canExpand = !cycle && depth < MAX_TREE_DEPTH && relations.length > 0;
    const isExpanded = expanded.has(fn.id) && canExpand;
    if (depth >= MAX_TREE_DEPTH && relations.length > 0) budget.truncated = true;
    const nextAncestors = new Set(ancestors).add(fn.id);
    const children = isExpanded
      ? relations.slice(0, COMPONENT_VIEW_LIMIT)
        .map((childRelation) => build(childRelation.target, childRelation, nextAncestors, depth + 1))
        .filter((child): child is TreeNodeData => Boolean(child))
      : [];
    return {
      fn,
      relation,
      relations,
      expanded: isExpanded,
      unresolvedCount: index.unresolvedBySource.get(fn.id) ?? 0,
      children,
      cycle
    };
  };
  const treeRoot = build(root, undefined, new Set(), 0);
  if (!treeRoot) return { root: { fn: root, relations: [], expanded: false, unresolvedCount: 0, children: [], cycle: false }, truncated: true };
  return { root: treeRoot, truncated: budget.truncated };
}

function TreeNode({ node, selectedId, cursorId, search, onToggle, onSelect, onJump }: {
  node: TreeNodeData;
  selectedId: string | null;
  cursorId: string | null;
  search: string;
  onToggle: (id: string) => void;
  onSelect: (fn: PublicFunction) => void;
  onJump: (fn: PublicFunction) => void;
}) {
  const classes = [
    'component-tree-card',
    node.fn.id === selectedId ? 'is-selected' : '',
    node.fn.id === cursorId ? 'is-cursor' : '',
    !node.relation ? 'is-root' : '',
    !matches(node.fn, search) ? 'is-dimmed' : ''
  ].filter(Boolean).join(' ');
  const canExpand = node.relations.length > 0 && !node.cycle;
  return (
    <div className="component-tree-node">
      {node.relation ? <div className={`component-tree-connection${node.relation.aiGuessed ? ' is-ai-reviewed' : ''}`}><span aria-hidden="true">↳</span> {node.relation.aiGuessed ? 'AI-reviewed · ' : ''}renders {node.relation.tag}{node.relation.count > 1 ? ` ×${node.relation.count}` : ''}{node.relation.confidence === 'possible' ? ' · conditional' : ''}</div> : null}
      <article className={classes}>
        <div className="component-tree-card-heading">
          <button
            type="button"
            className="component-tree-title"
            aria-expanded={canExpand ? node.expanded : undefined}
            onClick={() => canExpand ? onToggle(node.fn.id) : onSelect(node.fn)}
          >
            <strong>{node.fn.name}</strong>
            <span className="tiny-badge">component</span>
            {!node.relation ? <span className="tiny-badge root-badge">root</span> : null}
          </button>
          <button type="button" className="text-button" onClick={() => onSelect(node.fn)}>Details</button>
        </div>
        <div className="component-tree-file">{node.fn.file}:{node.fn.startLine}</div>
        <p className="component-tree-summary">{relationSummary(node)}</p>
        {node.unresolvedCount > 0 ? <small className="component-tree-unresolved">{node.unresolvedCount} external or unresolved JSX {node.unresolvedCount === 1 ? 'element' : 'elements'} hidden</small> : null}
        <div className="component-tree-actions">
          {canExpand ? <button type="button" className="text-button" onClick={() => onToggle(node.fn.id)}>{node.expanded ? 'Collapse' : `Show ${node.relations.length} rendered ${node.relations.length === 1 ? 'component' : 'components'}`}</button> : null}
          <button type="button" className="text-button" onClick={() => onJump(node.fn)}>Open in editor</button>
        </div>
      </article>
      {node.expanded && node.children.length > 0 ? (
        <div className="component-tree-children">
          {node.children.map((child) => <TreeNode key={`${child.fn.id}-${child.relation?.tag ?? ''}`} node={child} selectedId={selectedId} cursorId={cursorId} search={search} onToggle={onToggle} onSelect={onSelect} onJump={onJump} />)}
        </div>
      ) : null}
    </div>
  );
}

export function ComponentTree({ snapshot, relationIndex, root, selectedId, cursorId, search, onSelect, onJump }: {
  snapshot: ProjectSnapshot;
  relationIndex?: ComponentRelationIndex;
  root: PublicFunction | undefined;
  selectedId: string | null;
  cursorId: string | null;
  search: string;
  onSelect: (fn: PublicFunction) => void;
  onJump: (fn: PublicFunction) => void;
}) {
  const index = useMemo(() => relationIndex ?? getComponentRelations(snapshot), [snapshot, relationIndex]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(root ? [root.id] : []));
  useEffect(() => {
    setExpanded(new Set(root ? [root.id] : []));
  }, [root?.id]);
  const tree = useMemo(() => root ? buildTree(root, index, expanded) : undefined, [root, index, expanded]);
  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  if (!root || !tree) {
    return <section className="card empty-state"><h2>No component root found</h2><p>Choose another root component or open the technical call graph.</p></section>;
  }
  return (
    <section className="component-tree-view" aria-label="Component structure">
      <div className="component-tree-help">
        <span>Start at the root card, then expand a branch to see what it renders. Connections are static JSX relationships.</span>
        {selectedId && selectedId !== root.id ? <button type="button" className="text-button" onClick={() => onSelect(root)}>Back to {root.name}</button> : null}
      </div>
      {tree.truncated ? <div className="flow-limit-note">This branch is large, so only the first {MAX_TREE_NODES} visible nodes are shown. Collapse a branch or choose another root.</div> : null}
      <TreeNode node={tree.root} selectedId={selectedId} cursorId={cursorId} search={search} onToggle={toggle} onSelect={onSelect} onJump={onJump} />
    </section>
  );
}
