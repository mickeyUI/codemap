import type { CallSite, DataFlowEdge, ProjectSnapshot, PublicFunction } from '../src/types';

export type RelationshipFilter = 'all' | 'props' | 'return' | 'emit' | 'unresolved';

const KIND_LABELS: Record<DataFlowEdge['kind'], string> = {
  props: 'Props · parent → child',
  return: 'Returned JSX · child → parent',
  emit: 'Callback emission · child → parent'
};

function unresolvedJsx(snapshot: ProjectSnapshot, rootId: string | null, filter: RelationshipFilter): CallSite[] {
  if (filter !== 'all' && filter !== 'unresolved') return [];
  return snapshot.callSites.filter((call) =>
    call.kind === 'jsx'
    && call.status === 'unknown'
    && (!rootId || call.sourceFunctionId === rootId)
  );
}

/**
 * Optional, read-only view of static data flow. It deliberately has no AI
 * suggestions: only resolved JSX can produce an edge, and unresolved JSX is
 * listed separately as uncertain.
 */
export function DataFlowView({ snapshot, rootId, filter, onSelect, onJump }: {
  snapshot: ProjectSnapshot;
  rootId: string | null;
  filter: RelationshipFilter;
  onSelect: (fn: PublicFunction) => void;
  onJump: (fn: PublicFunction) => void;
}) {
  const edges = (snapshot.dataFlow ?? []).filter((edge) =>
    (filter === 'all' || filter === edge.kind)
    && (!rootId || edge.sourceId === rootId || edge.targetId === rootId)
  );
  const unresolved = unresolvedJsx(snapshot, rootId, filter);
  const root = rootId ? snapshot.functions.find((fn) => fn.id === rootId) : undefined;
  return (
    <section className="card data-flow-view" aria-label="Static data flow">
      <div className="card-heading-row">
        <div><div className="eyebrow">Opt-in semantic view</div><h2>Data flow{root ? ` · ${root.name}` : ''}</h2></div>
        <span className="badge">{edges.length} static {edges.length === 1 ? 'edge' : 'edges'}</span>
      </div>
      <p className="muted data-flow-explainer">
        Props flow from parent to child. Returned JSX and possible callback emissions flow in the opposite direction.
        These are static inferences from resolved JSX, not AI conclusions.
      </p>
      {edges.length === 0 && unresolved.length === 0 ? (
        <div className="empty-state"><h3>No matching static relationships</h3><p>Choose another relationship filter or component root. Unresolved JSX is never assigned a guessed target.</p></div>
      ) : null}
      <div className="data-flow-list">
        {edges.map((edge) => {
          const source = snapshot.functions.find((fn) => fn.id === edge.sourceId);
          const target = snapshot.functions.find((fn) => fn.id === edge.targetId);
          return (
            <article className="data-flow-edge" key={edge.id}>
              <div className="data-flow-edge-heading">
                <span className={`badge data-flow-kind data-flow-kind-${edge.kind}`}>{KIND_LABELS[edge.kind]}</span>
                <span className={edge.confidence === 'possible' ? 'unknown-label' : 'ai-label'}>{edge.confidence}</span>
              </div>
              <div className="data-flow-route">
                <button type="button" className="text-button" onClick={() => source && onSelect(source)}>{edge.sourceName}</button>
                <span aria-hidden="true">→</span>
                <button type="button" className="text-button" onClick={() => target && onSelect(target)}>{edge.targetName}</button>
                <code>{edge.tag}</code>
              </div>
              {edge.properties.length > 0 ? (
                <div className="data-flow-properties">
                  <span className="section-label">Properties</span>
                  <ul>{edge.properties.map((property, index) => <li key={`${property.name}-${index}`}><code>{property.name}</code><span>{property.kind === 'boolean' ? 'true' : property.value}</span></li>)}</ul>
                </div>
              ) : null}
              {edge.condition ? <small className="data-flow-condition">Possible when: {edge.condition}</small> : null}
              <div className="data-flow-edge-actions">
                {source ? <button type="button" className="text-button" onClick={() => onJump(source)}>Open {source.name}</button> : null}
                {target ? <button type="button" className="text-button" onClick={() => onJump(target)}>Open {target.name}</button> : null}
                <span className="muted">line {edge.line}</span>
              </div>
            </article>
          );
        })}
      </div>
      {unresolved.length > 0 ? (
        <div className="unresolved-flow-list">
          <div className="section-label">Unresolved JSX · no target assigned</div>
          {unresolved.map((call) => (
            <div className="unresolved-flow-row" key={call.id}>
              <code>? {call.raw}</code>
              <span className="unknown-label">uncertain</span>
              {call.condition ? <small>conditional: {call.condition}</small> : null}
              <small>{call.reason ?? 'The target could not be resolved statically.'}</small>
            </div>
          ))}
        </div>
      ) : null}
      <p className="muted data-flow-footnote">Static edges are derived locally. AI suggestions remain separate and require explicit review.</p>
      <span className="muted data-flow-helper">{root ? `Focused on ${root.name}` : 'All static data-flow edges'}</span>
    </section>
  );
}
