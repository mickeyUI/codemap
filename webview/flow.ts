import type { GraphEdge, ProjectSnapshot, PublicFunction } from '../src/types';

// Focused views stay small enough to lay out and render comfortably. The full
// graph remains available as an explicit, opt-in mode.
export const FLOW_OVERVIEW_LIMIT = 24;
export const FLOW_CALLEE_LIMIT = 24;
export const FLOW_UNKNOWN_LIMIT = 12;

export interface FlowViewOptions {
  entryId: string | null;
  path: readonly string[];
  focusEntry: boolean;
}

export interface FlowView {
  kind: 'overview' | 'detail';
  functions: PublicFunction[];
  edges: GraphEdge[];
  rootId: string | null;
  unknownCount: number;
  truncated: boolean;
}

function byFileAndName(a: PublicFunction, b: PublicFunction): number {
  return a.file.localeCompare(b.file) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

/**
 * Entry points and components are the best available approximation of a
 * repository's main flow. If neither exists, use functions with no incoming
 * resolved call as roots. The selected entry is always included.
 */
function overviewCandidates(snapshot: ProjectSnapshot, selected: PublicFunction | undefined): PublicFunction[] {
  const entryIds = new Set(snapshot.entryPoints.map((entry) => entry.id));
  const entries = snapshot.functions.filter((fn) => entryIds.has(fn.id));
  const components = snapshot.functions.filter((fn) => fn.isComponent && !entryIds.has(fn.id));
  let candidates = [...entries, ...components];

  if (candidates.length === 0) {
    const functionIds = new Set(snapshot.functions.map((fn) => fn.id));
    const incoming = new Set(
      snapshot.edges
        .filter((edge) => !edge.unknown && functionIds.has(edge.target))
        .map((edge) => edge.target)
    );
    candidates = snapshot.functions.filter((fn) => !incoming.has(fn.id));
  }

  if (selected && !candidates.some((fn) => fn.id === selected.id)) {
    candidates = [selected, ...candidates];
  }

  return candidates.sort((a, b) => {
    if (selected && a.id === selected.id) return -1;
    if (selected && b.id === selected.id) return 1;
    const aEntry = entryIds.has(a.id);
    const bEntry = entryIds.has(b.id);
    if (aEntry !== bEntry) return aEntry ? -1 : 1;
    const aComponent = a.isComponent;
    const bComponent = b.isComponent;
    if (aComponent !== bComponent) return aComponent ? -1 : 1;
    return byFileAndName(a, b);
  });
}

function emptyView(kind: FlowView['kind'], rootId: string | null = null): FlowView {
  return { kind, functions: [], edges: [], rootId, unknownCount: 0, truncated: false };
}

/**
 * Select only the nodes needed for the current flow level. Overview candidates
 * are entry points/components (or root functions). A detail level contains the
 * current function and its direct resolved callees, plus a bounded set of
 * unknown-call nodes. It deliberately does not compute the transitive closure.
 */
export function getFlowView(snapshot: ProjectSnapshot, options: FlowViewOptions): FlowView {
  const functionsById = new Map(snapshot.functions.map((fn) => [fn.id, fn]));
  const validPath = options.path.filter((id) => functionsById.has(id));

  if (validPath.length > 0) {
    const currentId = validPath[validPath.length - 1];
    const current = functionsById.get(currentId);
    if (!current) return emptyView('detail');

    const directEdges = snapshot.edges.filter((edge) => edge.source === currentId);
    const resolvedTargetIds = [...new Set(
      directEdges
        .filter((edge) => !edge.unknown && functionsById.has(edge.target) && edge.target !== currentId)
        .map((edge) => edge.target)
    )];
    const callees = resolvedTargetIds
      .map((id) => functionsById.get(id))
      .filter((fn): fn is PublicFunction => Boolean(fn))
      .sort(byFileAndName);
    const visibleCallees = callees.slice(0, FLOW_CALLEE_LIMIT);
    const visibleIds = new Set([currentId, ...visibleCallees.map((fn) => fn.id)]);
    const unknownEdges = directEdges.filter((edge) => edge.unknown).slice(0, FLOW_UNKNOWN_LIMIT);
    const resolvedEdges = directEdges.filter((edge) => !edge.unknown && visibleIds.has(edge.target));
    const unknownCount = directEdges.filter((edge) => edge.unknown).length;

    return {
      kind: 'detail',
      functions: [current, ...visibleCallees],
      edges: [...resolvedEdges, ...unknownEdges],
      rootId: currentId,
      unknownCount,
      truncated: callees.length > FLOW_CALLEE_LIMIT || unknownCount > FLOW_UNKNOWN_LIMIT
    };
  }

  const selected = options.entryId ? functionsById.get(options.entryId) : undefined;
  const candidates = options.focusEntry && selected ? [selected] : overviewCandidates(snapshot, selected);
  const visibleFunctions = candidates.slice(0, FLOW_OVERVIEW_LIMIT);
  const visibleIds = new Set(visibleFunctions.map((fn) => fn.id));
  const edges = snapshot.edges.filter((edge) =>
    !edge.unknown && visibleIds.has(edge.source) && visibleIds.has(edge.target)
  );
  const unknownCount = snapshot.edges.filter((edge) => edge.unknown && visibleIds.has(edge.source)).length;

  return {
    kind: 'overview',
    functions: visibleFunctions,
    edges,
    rootId: selected?.id ?? null,
    unknownCount,
    truncated: candidates.length > FLOW_OVERVIEW_LIMIT
  };
}
