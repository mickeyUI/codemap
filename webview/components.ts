import type { CallSite, GraphEdge, ProjectSnapshot, PublicFunction, RenderNode } from '../src/types';

export const COMPONENT_VIEW_LIMIT = 24;

export interface ComponentViewOptions {
  entryId: string | null;
  path: readonly string[];
}

export interface ComponentView {
  functions: PublicFunction[];
  edges: GraphEdge[];
  rootId: string | null;
  unresolvedCount: number;
  truncated: boolean;
  summary: string;
}

interface RenderTag {
  tag: string;
  line: number;
}

export interface ComponentRelation {
  source: PublicFunction;
  target: PublicFunction;
  tag: string;
  count: number;
  /** AI-reviewed JSX is shown as a reviewed relationship, never as static fact. */
  aiGuessed?: boolean;
  confidence?: 'confirmed' | 'possible';
  condition?: string;
}

export interface ComponentRelationIndex {
  relations: ComponentRelation[];
  bySource: Map<string, ComponentRelation[]>;
  unresolvedBySource: Map<string, number>;
}

const TRANSPARENT_TAGS = new Set(['Fragment', 'React.Fragment', 'StrictMode', 'React.StrictMode']);

export function isComponentFunction(fn: PublicFunction): boolean {
  return fn.isComponent || (Boolean(fn.renderTree) && /^[A-Z]/.test(fn.name));
}

function isComponentTag(tag: string): boolean {
  if (TRANSPARENT_TAGS.has(tag)) return false;
  const finalName = tag.split('.').pop() ?? tag;
  return /^[A-Z]/.test(finalName);
}

/**
 * Collect component boundaries in the returned JSX. Intrinsic elements are
 * transparent; once a component is found, its own render tree owns its children.
 */
function directRenderTags(fn: PublicFunction): RenderTag[] {
  const result: RenderTag[] = [];
  const visit = (node: RenderNode) => {
    if (isComponentTag(node.tag)) {
      result.push({ tag: node.tag, line: node.line });
      return;
    }
    for (const child of node.children) visit(child);
  };
  if (fn.renderTree) visit(fn.renderTree);
  return result;
}

function byFileAndName(a: PublicFunction, b: PublicFunction): number {
  return a.file.localeCompare(b.file) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

function formatNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

function callForTag(calls: CallSite[], tag: RenderTag): CallSite | undefined {
  return calls.find((call) => call.line === tag.line && call.raw === tag.tag)
    ?? calls.find((call) => call.raw === tag.tag);
}

function canUseUniqueNameFallback(call: CallSite | undefined): boolean {
  // A barrel file can contain re-exports but no local function declarations.
  // Only use the name fallback for that lookup miss (or when no call was
  // extracted). External/missing imports and explicit export errors stay hidden.
  return !call || call.reason === 'No matching definition was found.';
}

/** Build direct JSX composition links without treating hooks or utility calls as components. */
export function getComponentRelations(snapshot: ProjectSnapshot): ComponentRelationIndex {
  const functionsById = new Map(snapshot.functions.map((fn) => [fn.id, fn]));
  const components = snapshot.functions.filter(isComponentFunction);
  const callsBySource = new Map<string, CallSite[]>();
  for (const call of snapshot.callSites) {
    if (call.kind !== 'jsx' || !call.sourceFunctionId) continue;
    const calls = callsBySource.get(call.sourceFunctionId) ?? [];
    calls.push(call);
    callsBySource.set(call.sourceFunctionId, calls);
  }

  const relations = new Map<string, ComponentRelation>();
  const unresolvedBySource = new Map<string, number>();
  for (const source of components) {
    const calls = callsBySource.get(source.id) ?? [];
    for (const tag of directRenderTags(source)) {
      const call = callForTag(calls, tag);
      let target = call?.targetId ? functionsById.get(call.targetId) : undefined;
      if (!target && canUseUniqueNameFallback(call)) {
        // Some barrel/re-export forms are not resolved by the general call
        // resolver. A unique exact component name is a safe static fallback;
        // ambiguous names remain hidden rather than being guessed.
        const simpleName = tag.tag.split('.').pop() ?? tag.tag;
        const candidates = components.filter((candidate) =>
          candidate.id !== source.id
          && (candidate.name === simpleName || candidate.qualifiedName === simpleName)
        );
        const sameFile = candidates.filter((candidate) => candidate.file === source.file);
        target = sameFile.length === 1 ? sameFile[0] : candidates.length === 1 ? candidates[0] : undefined;
      }
      if (!target || target.id === source.id) {
        unresolvedBySource.set(source.id, (unresolvedBySource.get(source.id) ?? 0) + 1);
        continue;
      }
      const key = `${source.id}\0${target.id}`;
      const existing = relations.get(key);
      if (existing) {
        existing.count += 1;
        if (call && !call.aiGuessed) existing.aiGuessed = undefined;
        if (call?.possible) existing.confidence = 'possible';
        existing.condition ??= call?.condition;
      } else {
        relations.set(key, {
          source,
          target,
          tag: tag.tag,
          count: 1,
          ...(call?.aiGuessed ? { aiGuessed: true } : {}),
          confidence: call?.possible ? 'possible' : 'confirmed',
          ...(call?.condition ? { condition: call.condition } : {})
        });
      }
    }
  }
  const relationList = [...relations.values()];
  const bySource = new Map<string, ComponentRelation[]>();
  for (const relation of relationList) {
    const sourceRelations = bySource.get(relation.source.id) ?? [];
    sourceRelations.push(relation);
    bySource.set(relation.source.id, sourceRelations);
  }
  return { relations: relationList, bySource, unresolvedBySource };
}

function chooseRoot(snapshot: ProjectSnapshot, index: ComponentRelationIndex, options: ComponentViewOptions): PublicFunction | undefined {
  const functionsById = new Map(snapshot.functions.map((fn) => [fn.id, fn]));
  const components = snapshot.functions.filter(isComponentFunction);
  const validPath = options.path.filter((id) => {
    const fn = functionsById.get(id);
    return Boolean(fn && isComponentFunction(fn));
  });
  if (validPath.length > 0) return functionsById.get(validPath[validPath.length - 1]);

  const selected = options.entryId ? functionsById.get(options.entryId) : undefined;
  if (selected && isComponentFunction(selected)) return selected;

  const entryComponent = snapshot.entryPoints
    .map((entry) => functionsById.get(entry.id))
    .find((fn): fn is PublicFunction => Boolean(fn && isComponentFunction(fn)));
  if (entryComponent) return entryComponent;

  const incoming = new Set(index.relations.map((relation) => relation.target.id));
  return components.find((fn) => fn.name === 'App' && !incoming.has(fn.id))
    ?? components.find((fn) => !incoming.has(fn.id))
    ?? components[0];
}

/**
 * Return one focused component level. The root and its direct rendered
 * components are shown; clicking a child can drill into that child next.
 */
export function getComponentView(snapshot: ProjectSnapshot, options: ComponentViewOptions, providedIndex?: ComponentRelationIndex): ComponentView {
  const index = providedIndex ?? getComponentRelations(snapshot);
  const current = chooseRoot(snapshot, index, options);
  if (!current) {
    return { functions: [], edges: [], rootId: null, unresolvedCount: 0, truncated: false, summary: 'No React components found' };
  }

  const currentRelations = index.relations
    .filter((relation) => relation.source.id === current.id)
    .sort((a, b) => byFileAndName(a.target, b.target));
  const visibleRelations = currentRelations.slice(0, COMPONENT_VIEW_LIMIT);
  const functions = [current, ...visibleRelations.map((relation) => relation.target)];
  const edges = visibleRelations.map((relation): GraphEdge => ({
    id: `render::${relation.source.id}->${relation.target.id}::${relation.tag}`,
    source: relation.source.id,
    target: relation.target.id,
    label: `${relation.aiGuessed ? 'AI-reviewed · ' : ''}renders ${relation.tag}${relation.count > 1 ? ` ×${relation.count}` : ''}`,
    kind: 'render',
    confidence: relation.confidence,
    condition: relation.condition,
    aiGuessed: relation.aiGuessed,
    dashed: Boolean(relation.aiGuessed)
  }));
  const names = currentRelations.slice(0, 3).map((relation) => relation.target.name);
  const remaining = currentRelations.length - names.length;
  const summary = currentRelations.length === 0
    ? `${current.name} has no resolvable component children`
    : `${current.name} renders ${formatNames(names)}${remaining > 0 ? ` and ${remaining} more` : ''}`;
  const validPath = options.path.filter((id) => snapshot.functions.some((fn) => fn.id === id && isComponentFunction(fn)));

  return {
    functions,
    edges,
    rootId: validPath[0] ?? current.id,
    unresolvedCount: index.unresolvedBySource.get(current.id) ?? 0,
    truncated: currentRelations.length > COMPONENT_VIEW_LIMIT,
    summary
  };
}
