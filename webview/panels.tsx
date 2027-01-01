import type { AiStatus } from '../src/ai/service';
import type { ProjectSnapshot, PublicFunction, RenderNode } from '../src/types';

export interface AiDescription {
  text: string;
  label: string;
  source: 'ai' | 'offline';
}
export interface AiSummary {
  text: string;
  label: string;
  source: 'ai' | 'basic';
}

export function FunctionDetails({ fn, snapshot, aiStatus, descriptions, structureMode = false, compositionSummary, onJump, onDescribe, onResolve, onReview }: {
  fn: PublicFunction | undefined;
  snapshot: ProjectSnapshot;
  aiStatus: AiStatus | undefined;
  descriptions: Record<string, AiDescription>;
  structureMode?: boolean;
  compositionSummary?: string;
  onJump: (fn: PublicFunction) => void;
  onDescribe: (id: string) => void;
  onResolve: (callId: string) => void;
  onReview: (callId: string, accepted: boolean) => void;
}) {
  if (!fn) {
    return <section className="card details-card"><h2>{structureMode ? 'Component details' : 'Function details'}</h2><p className="muted">Select a {structureMode ? 'component' : 'function'} card to inspect its description{structureMode ? ' and rendered components' : ', control flow, and calls'}.</p></section>;
  }
  const aiDescription = descriptions[fn.id];
  const descriptionLabel = aiDescription?.label ?? (fn.descriptionSource === 'docstring' ? 'Docstring' : fn.descriptionSource === 'comment' ? 'Comment above' : 'Signature');
  const calls = snapshot.callSites.filter((call) => call.sourceFunctionId === fn.id && (call.status === 'unknown' || call.aiGuessed));
  return (
    <section className="card details-card">
      <div className="card-heading-row">
        <div>
          <div className="eyebrow">{fn.file}:{fn.startLine}</div>
          <h2>{fn.qualifiedName}</h2>
        </div>
        <button type="button" className="secondary-button" onClick={() => onJump(fn)}>Open in editor</button>
      </div>
      <div className="badge-row">
        <span className="badge">{fn.kind}</span>
        {fn.isAsync ? <span className="badge badge-async">async</span> : null}
        {fn.isExported ? <span className="badge">exported</span> : null}
        {fn.isComponent ? <span className="badge badge-component">React component</span> : null}
      </div>
      <div className="description-block">
        <div className="section-label">{descriptionLabel}</div>
        <p>{aiDescription?.text ?? fn.description}</p>
        {aiDescription?.source === 'ai' ? <span className="ai-label">AI-generated · review before relying on it</span> : null}
      </div>
      {structureMode && compositionSummary?.startsWith(`${fn.name} `) ? (
        <div className="description-block composition-details"><div className="section-label">What this component renders</div><p>{compositionSummary}</p></div>
      ) : null}
      <div className="signature-block"><span className="section-label">Signature</span><code>{fn.signature}</code></div>
      {fn.component ? <ComponentSemanticsDetails component={fn.component} /> : null}
      <div className="detail-actions">
        {aiStatus?.enabled && fn.descriptionSource === 'signature' ? (
          <button type="button" className="secondary-button" onClick={() => onDescribe(fn.id)}>Explain with AI</button>
        ) : null}
      </div>
      <details className="flow-details">
        <summary>Control flow <span className="muted">({fn.controlFlow.length} steps)</span></summary>
        <ol className="flow-timeline">
          {fn.controlFlow.map((event) => (
            <li key={event.id} className={`flow-event flow-${event.type}`}>
              <span className="flow-event-line">{event.line}</span>
              <span className={`flow-badge flow-badge-${event.type}`}>{event.type}</span>
              <span>{event.label}</span>
            </li>
          ))}
        </ol>
      </details>
      {fn.renderTree ? (
        <details className="flow-details">
          <summary>React render tree</summary>
          <ul className="render-tree"><RenderTree node={fn.renderTree} /></ul>
        </details>
      ) : null}
      {calls.length > 0 ? (
        <div className="call-list">
          <div className="section-label">Calls and JSX needing attention</div>
          {calls.map((call) => {
            const suggestion = snapshot.aiSuggestions?.find((candidate) => candidate.callId === call.id);
            return (
              <div className="call-row" key={call.id}>
                <code>{call.kind === 'jsx' ? `<${call.raw} />` : call.raw}</code>
                <span className={call.aiGuessed ? 'ai-label' : 'unknown-label'}>{call.aiGuessed ? 'Reviewed AI link' : suggestion ? 'AI suggestion pending' : 'unknown · no target assigned'}</span>
                {suggestion ? (
                  <div className="ai-review-actions">
                    <strong>{suggestion.targetName}</strong>
                    <small>{suggestion.targetFile} · {suggestion.reason}</small>
                    <button type="button" className="primary-button" onClick={() => onReview(call.id, true)}>Accept</button>
                    <button type="button" className="secondary-button" onClick={() => onReview(call.id, false)}>Reject</button>
                  </div>
                ) : call.status === 'unknown' && aiStatus?.enabled ? (
                  <button type="button" className="text-button" onClick={() => onResolve(call.id)}>Suggest with AI</button>
                ) : null}
                {call.reason ? <small>{call.reason}</small> : null}
                {call.condition ? <small>Conditional JSX: {call.condition}</small> : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

function ComponentSemanticsDetails({ component }: { component: NonNullable<PublicFunction['component']> }) {
  return (
    <details className="flow-details semantic-details">
      <summary>Component semantics <span className="muted">· static, offline</span></summary>
      <div className="semantic-grid">
        <div><span className="section-label">Purpose</span><p>{component.purpose}</p><small>{component.purposeSource === 'documentation' ? 'from source documentation' : 'from static JSX inference'}</small></div>
        <div><span className="section-label">Props ({component.props.length})</span>{component.props.length ? <ul>{component.props.map((prop) => <li key={`${prop.name}-${prop.line}`}><code>{prop.name}</code><span>{prop.required ? 'required' : 'optional'}{prop.type ? ` · ${prop.type}` : ''}{prop.defaultValue ? ` · default ${prop.defaultValue}` : ''}</span></li>)}</ul> : <p className="muted">No destructured or named props detected.</p>}</div>
        <div><span className="section-label">State ({component.state.length})</span>{component.state.length ? <ul>{component.state.map((state) => <li key={`${state.name}-${state.line}`}><code>{state.name}</code><span>{state.setter ? `setter ${state.setter}` : ''}{state.initialValue ? ` · initial ${state.initialValue}` : ''}</span></li>)}</ul> : <p className="muted">No useState or useReducer declaration detected.</p>}</div>
        <div><span className="section-label">Hooks ({component.hooks.length})</span>{component.hooks.length ? <div className="badge-row">{component.hooks.map((hook) => <span className="badge" key={`${hook.name}-${hook.line}`}>{hook.name} · {hook.line}</span>)}</div> : <p className="muted">No hook calls detected.</p>}</div>
        <div><span className="section-label">Direct JSX children ({component.children.length})</span>{component.children.length ? <ul>{component.children.map((child, index) => <li key={`${child.tag}-${child.line}-${index}`}><code>{child.tag}</code><span>{child.component ? 'component' : 'intrinsic'}{child.possible ? ' · conditional' : ''}</span></li>)}</ul> : <p className="muted">No direct component children.</p>}</div>
        <div><span className="section-label">Returns ({component.returns.length})</span>{component.returns.length ? <ul>{component.returns.map((item, index) => <li key={`${item.line}-${index}`}><code>line {item.line}</code><span>{item.possible ? 'possible branch · ' : ''}{item.expression}</span></li>)}</ul> : <p className="muted">No return expression detected.</p>}</div>
        <div><span className="section-label">Callback emissions ({component.emits.length})</span>{component.emits.length ? <ul>{component.emits.map((emit, index) => <li key={`${emit.name}-${index}`}><code>{emit.name}</code><span>on {emit.targetTag} · {emit.handler}</span></li>)}</ul> : <p className="muted">No simple callback props detected.</p>}</div>
      </div>
    </details>
  );
}

function RenderTree({ node }: { node: RenderNode }) {
  return (
    <li>
      <div className="render-node"><code>&lt;{node.tag}&gt;</code><small>line {node.line}</small>{node.possible ? <span className="unknown-label">conditional</span> : null}</div>
      {node.condition ? <small className="data-flow-condition">condition: {node.condition}</small> : null}
      {node.attributes && node.attributes.length > 0 ? (
        <ul className="render-attributes">{node.attributes.map((attribute, index) => <li key={`${attribute.name}-${index}`}><code>{attribute.name}</code><span>{attribute.kind === 'boolean' ? 'true' : attribute.value}</span><small>{attribute.kind}</small></li>)}</ul>
      ) : null}
      {node.children.length > 0 ? <ul>{node.children.map((child, index) => <RenderTree key={`${child.tag}-${child.line}-${index}`} node={child} />)}</ul> : null}
    </li>
  );
}

export function LibrariesPanel({ snapshot }: { snapshot: ProjectSnapshot }) {
  const groups = [
    { title: 'Third-party libraries', libraries: snapshot.libraries.filter((library) => !library.builtIn) },
    { title: 'Built-in libraries', libraries: snapshot.libraries.filter((library) => library.builtIn) }
  ];
  return (
    <div className="panel-stack">
      {groups.map((group) => (
        <section className="card" key={group.title}>
          <div className="card-heading-row"><h2>{group.title}</h2><span className="count-chip">{group.libraries.length}</span></div>
          {group.libraries.length === 0 ? <p className="muted">No {group.title.toLowerCase()} imports found.</p> : (
            <div className="library-grid">
              {group.libraries.map((library) => (
                <article className="library-card" key={`${library.builtIn}-${library.name}`}>
                  <div className="card-heading-row"><h3>{library.name}</h3><span className="badge">{library.builtIn ? 'built-in' : 'third-party'}</span></div>
                  <p>{library.description}</p>
                  <div className="section-label">Used in</div>
                  <ul className="file-list">{library.usedIn.map((file) => <li key={file}><code>{file}</code></li>)}</ul>
                </article>
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

export function SummaryPanel({ snapshot, aiSummary, aiStatus, onSummarize }: {
  snapshot: ProjectSnapshot;
  aiSummary: AiSummary | undefined;
  aiStatus: AiStatus | undefined;
  onSummarize: () => void;
}) {
  const stats = [
    ['Source files', snapshot.summary.fileCount],
    ['Functions', snapshot.summary.functionCount],
    ['Call sites', snapshot.summary.callCount],
    ['Resolved', snapshot.summary.resolvedCallCount],
    ['Unknown', snapshot.summary.unknownCallCount],
    ['Libraries', snapshot.summary.libraryCount],
    ['Lines scanned', snapshot.summary.linesOfCode]
  ] as const;
  return (
    <div className="panel-stack">
      <section className="card">
        <div className="card-heading-row"><div><div className="eyebrow">Offline snapshot</div><h2>Project summary</h2></div><span className="count-chip">{snapshot.files.length} files</span></div>
        <div className="stats-grid">{stats.map(([label, value]) => <div className="stat-card" key={label}><strong>{value}</strong><span>{label}</span></div>)}</div>
        <div className="badge-row">{Object.entries(snapshot.summary.languageCounts).map(([language, count]) => <span className="badge" key={language}>{language} · {count}</span>)}</div>
      </section>
      <section className="card">
        <div className="card-heading-row"><div><div className="eyebrow">{aiSummary?.label ?? 'Basic statistics'}</div><h2>Repository brief</h2></div>{aiStatus?.enabled ? <button type="button" className="secondary-button" onClick={onSummarize}>Refresh AI summary</button> : <span className="badge">AI off</span>}</div>
        {aiSummary?.source === 'ai' && aiSummary.text ? <p className="ai-summary">{aiSummary.text}</p> : <p className="muted">The basic statistics above are available without an AI key. Enable an optional provider to generate a labelled AI summary.</p>}
        {aiSummary?.source === 'ai' ? <span className="ai-label">AI-generated · static facts are shown alongside it</span> : null}
      </section>
    </div>
  );
}

export function CollapsedFiles({ snapshot, onExpand }: { snapshot: ProjectSnapshot; onExpand: () => void }) {
  const files = snapshot.files.filter((file) => file.functionCount > 0);
  return (
    <section className="card collapsed-card">
      <div className="card-heading-row"><div><div className="eyebrow">Large graph protection</div><h2>{files.length} file groups are collapsed</h2></div><button type="button" className="primary-button" onClick={onExpand}>Expand graph</button></div>
      <p className="muted">The repository has more than 40 functions. Expand when you are ready to lay out the full diagram.</p>
      <div className="collapsed-file-grid">{files.map((file) => <div className="collapsed-file" key={file.file}><code>{file.file}</code><span>{file.functionCount} functions · {file.language}</span></div>)}</div>
    </section>
  );
}
