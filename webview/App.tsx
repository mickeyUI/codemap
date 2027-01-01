import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AiStatus } from '../src/ai/service';
import type { ExtensionMessage, WebviewMessage } from '../src/messages';
import type { ProjectSnapshot, PublicFunction } from '../src/types';
import { GraphCanvas, type GraphMode } from './graph';
import { HighLevelFlow } from './HighLevelFlow';
import { getFlowView } from './flow';
import { getComponentRelations, getComponentView, isComponentFunction } from './components';
import { ComponentTree } from './ComponentTree';
import { DataFlowView, type RelationshipFilter } from './DataFlow';
import {
  FunctionDetails,
  LibrariesPanel,
  SummaryPanel,
  type AiDescription,
  type AiSummary
} from './panels';
import { vscode } from './vscode';

type Tab = 'graph' | 'libraries' | 'summary';

function send(message: WebviewMessage): void {
  vscode.postMessage(message);
}

function functionMatches(fn: PublicFunction, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return false;
  return [fn.name, fn.qualifiedName, fn.file, fn.signature, fn.description]
    .some((value) => value.toLowerCase().includes(normalized));
}

export default function App() {
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState({ current: 0, total: 0, file: '' });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus | undefined>();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [entryId, setEntryId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('graph');
  const [search, setSearch] = useState('');
  const [focusEntry, setFocusEntry] = useState(true);
  const [graphMode, setGraphMode] = useState<GraphMode>('flow');
  const [showDataFlow, setShowDataFlow] = useState(false);
  const [relationshipFilter, setRelationshipFilter] = useState<RelationshipFilter>('all');
  const [drilldownPath, setDrilldownPath] = useState<string[]>([]);
  const [collapsedFiles, setCollapsedFiles] = useState<ReadonlySet<string>>(new Set());
  const [descriptions, setDescriptions] = useState<Record<string, AiDescription>>({});
  const [aiSummary, setAiSummary] = useState<AiSummary | undefined>();
  const initialized = useRef(false);

  useEffect(() => {
    const onMessage = (event: MessageEvent<ExtensionMessage>) => {
      const message = event.data;
      switch (message.type) {
        case 'snapshot': {
          const hasComponents = message.snapshot.functions.some(isComponentFunction);
          setSnapshot(message.snapshot);
          setLoading(false);
          setError(null);
          if (!initialized.current && message.snapshot.files.length > 0) {
            initialized.current = true;
            setEntryId(message.snapshot.entryPoints[0]?.id ?? message.snapshot.functions[0]?.id ?? null);
            // React projects start with their composition, not a wall of calls.
            setGraphMode(hasComponents ? 'components' : 'flow');
          } else if (initialized.current && message.snapshot.files.length === 0) {
            initialized.current = false;
            setGraphMode('flow');
            setShowDataFlow(false);
            setDrilldownPath([]);
          }
          if (initialized.current && message.snapshot.files.length > 0 && !hasComponents) {
            setGraphMode((current) => current === 'components' ? 'flow' : current);
            setShowDataFlow(false);
          }
          setSelectedId((current) => current && message.snapshot.functions.some((fn) => fn.id === current) ? current : null);
          setEntryId((current) => current && message.snapshot.functions.some((fn) => fn.id === current)
            ? current
            : message.snapshot.entryPoints[0]?.id ?? message.snapshot.functions[0]?.id ?? null);
          setDrilldownPath((current) => {
            const ids = new Set(message.snapshot.functions.map((fn) => fn.id));
            const next = current.filter((id) => ids.has(id));
            return next.length === current.length ? current : next;
          });
          setCollapsedFiles((current) => new Set([...current].filter((file) => message.snapshot.files.some((info) => info.file === file))));
          break;
        }
        case 'progress':
          setProgress(message);
          if (message.current === 0) setLoading(true);
          break;
        case 'notice': setNotice(message.message); break;
        case 'error': setError(message.message); setLoading(false); break;
        case 'cursor': setCursorId(message.functionId); break;
        case 'entry':
          setEntryId(message.functionId);
          setDrilldownPath([]);
          break;
        case 'aiStatus':
          setAiStatus(message.status);
          if (message.status.provider === 'off') {
            setAiSummary(undefined);
            setDescriptions({});
          }
          break;
        case 'aiDescription':
          setDescriptions((current) => ({
            ...current,
            [message.functionId]: { text: message.text, label: message.label, source: message.source }
          }));
          break;
        case 'aiSummary':
          setAiSummary({ text: message.text, label: message.label, source: message.source });
          break;
        case 'aiError': setAiError(message.message); break;
      }
    };
    window.addEventListener('message', onMessage);
    send({ type: 'ready' });
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const refresh = useCallback(() => {
    setLoading(true);
    setError(null);
    setAiError(null);
    send({ type: 'refresh' });
  }, []);

  // Search results retain the original jump-to-editor behavior.
  const selectFunction = useCallback((fn: PublicFunction) => {
    setSelectedId(fn.id);
    setTab('graph');
    send({ type: 'jump', functionId: fn.id });
    if (aiStatus?.enabled && fn.descriptionSource === 'signature') {
      send({ type: 'describe', functionId: fn.id });
    }
  }, [aiStatus?.enabled]);

  const toggleFile = useCallback((file: string) => {
    setCollapsedFiles((current) => {
      const next = new Set(current);
      if (next.has(file)) next.delete(file); else next.add(file);
      return next;
    });
  }, []);

  const flowView = useMemo(() => snapshot
    ? getFlowView(snapshot, { entryId, path: drilldownPath, focusEntry })
    : null, [snapshot, entryId, drilldownPath, focusEntry]);
  const componentIndex = useMemo(() => snapshot ? getComponentRelations(snapshot) : null, [snapshot]);
  const componentView = useMemo(() => snapshot
    ? getComponentView(snapshot, { entryId, path: drilldownPath }, componentIndex ?? undefined)
    : null, [snapshot, entryId, drilldownPath, componentIndex]);
  const hasComponents = useMemo(() => snapshot?.functions.some(isComponentFunction) ?? false, [snapshot]);

  const graphFunctions = graphMode === 'full'
    ? snapshot?.functions ?? []
    : graphMode === 'components'
      ? componentView?.functions ?? []
      : flowView?.functions ?? [];
  const graphEdges = graphMode === 'full'
    ? undefined
    : graphMode === 'components'
      ? componentView?.edges
      : flowView?.edges;
  const graphEntryId = graphMode === 'components'
    ? componentView?.rootId ?? entryId
    : graphMode === 'flow' && drilldownPath.length > 0 ? drilldownPath[0] : entryId;

  // Graph cards navigate one level instead of jumping immediately. The details
  // panel retains an explicit Open in editor action.
  const drilldownFunction = useCallback((fn: PublicFunction) => {
    setSelectedId(fn.id);
    setGraphMode((current) => current === 'full' ? 'flow' : current);
    setDrilldownPath((current) => {
      if (current.length === 0) {
        const rootId = graphMode === 'components' ? componentView?.rootId : entryId;
        return rootId && rootId !== fn.id ? [rootId, fn.id] : [fn.id];
      }
      if (current[current.length - 1] === fn.id) return current;
      const existingIndex = current.indexOf(fn.id);
      if (existingIndex >= 0) return current.slice(0, existingIndex + 1);
      return [...current, fn.id];
    });
  }, [graphMode, componentView?.rootId, entryId]);

  const changeGraphMode = useCallback((next: GraphMode) => {
    setGraphMode(next);
    if (next !== 'components') setShowDataFlow(false);
    setDrilldownPath([]);
    if (next === 'full' && snapshot && snapshot.functions.length > 40) {
      // Large full graphs start as file cards; expand only the files needed.
      setCollapsedFiles(new Set(snapshot.files.map((file) => file.file)));
    }
  }, [snapshot]);

  const selectedFunction = snapshot?.functions.find((fn) => fn.id === selectedId);
  const searchResults = useMemo(() => snapshot?.functions.filter((fn) => functionMatches(fn, search)).slice(0, 8) ?? [], [snapshot, search]);
  const selectedEntry = snapshot?.entryPoints.find((entry) => entry.id === entryId);
  const functionsSorted = useMemo(() => [...(snapshot?.functions ?? [])].sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name)), [snapshot]);
  const entryFunctionsSorted = graphMode === 'components' ? functionsSorted.filter(isComponentFunction) : functionsSorted;
  const entryValue = graphMode === 'components' ? componentView?.rootId ?? entryId : entryId;
  const componentMode = graphMode === 'components';
  const fullMode = graphMode === 'full';

  const header = (
    <header className="app-header">
      <div className="brand-block"><div className="brand-mark">CM</div><div><h1>CodeMap</h1><p>{snapshot ? `${snapshot.summary.fileCount} files · ${snapshot.summary.functionCount} functions · static analysis` : 'Interactive repository explorer'}</p></div></div>
      <div className="header-actions">
        <span className={`ai-chip ${aiStatus?.enabled ? 'is-enabled' : ''}`}>{aiStatus ? aiStatus.provider === 'off' ? 'AI off' : `${aiStatus.provider} · ${aiStatus.enabled ? 'ready' : 'key needed'}` : 'AI · checking'}</span>
        <button type="button" className="secondary-button" onClick={() => send({ type: 'configureAI' })}>AI settings</button>
        {aiStatus?.enabled || Object.values(descriptions).some((item) => item.source === 'ai') || snapshot?.edges.some((edge) => edge.aiGuessed) ? <button type="button" className="secondary-button" onClick={() => send({ type: 'clearAI' })}>Clear AI</button> : null}
        <button type="button" className="primary-button" onClick={refresh}>Rescan</button>
      </div>
    </header>
  );

  const banners = (
    <>
      {notice ? <div className="banner notice-banner"><span>{notice}</span><button type="button" className="text-button" onClick={() => setNotice(null)}>Dismiss</button></div> : null}
      {error ? <div className="banner error-banner"><span>{error}</span><button type="button" className="text-button" onClick={refresh}>Retry</button><button type="button" className="text-button" onClick={() => setError(null)}>Dismiss</button></div> : null}
      {aiError ? <div className="banner ai-error-banner"><span>{aiError}</span><button type="button" className="text-button" onClick={() => setAiError(null)}>Dismiss</button></div> : null}
      {loading && snapshot ? <div className="progress-banner"><span>Scanning {progress.current || '…'}{progress.total ? ` / ${progress.total}` : ''} {progress.file}</span><div className="progress-track"><div style={{ width: progress.total ? `${Math.min(100, (progress.current / progress.total) * 100)}%` : '35%' }} /></div></div> : null}
    </>
  );

  if (!snapshot) {
    return <div className="app-shell">{header}{banners}<main className="main-content"><div className="card loading-card"><div className="spinner" /><h2>{loading ? 'Building your repository map' : 'CodeMap could not start'}</h2><p>{loading ? 'Reading source files and parsing syntax locally. No code is executed.' : error ?? 'Try rescanning the workspace.'}</p>{!loading ? <button type="button" className="primary-button" onClick={refresh}>Try again</button> : null}</div></main></div>;
  }

  return (
    <div className="app-shell">
      {header}
      {banners}
      <nav className="tabs" aria-label="CodeMap views">
        <button type="button" className={tab === 'graph' ? 'active' : ''} onClick={() => setTab('graph')}>Project map</button>
        <button type="button" className={tab === 'libraries' ? 'active' : ''} onClick={() => setTab('libraries')}>Libraries <span>{snapshot.libraries.length}</span></button>
        <button type="button" className={tab === 'summary' ? 'active' : ''} onClick={() => setTab('summary')}>Summary</button>
      </nav>
      <main className="main-content">
        {snapshot.files.length === 0 ? (
          <section className="card empty-state"><div className="empty-icon">⌁</div><h2>No source files found</h2><p>Open a folder with Python, JavaScript, TypeScript, JSX, or TSX source files. Dependency, build, and secret-like files are skipped.</p><button type="button" className="primary-button" onClick={refresh}>Scan again</button></section>
        ) : (
          <>
            {tab === 'graph' ? (
              <div className="panel-stack">
                <section className="card graph-toolbar">
                  <label className="search-field"><span>Search</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={componentMode ? 'Component, file, or description' : 'Function, signature, or file'} /></label>
                  <label className="entry-field"><span>{componentMode ? 'Root component' : 'Entry point'}</span><select value={entryValue ?? ''} onChange={(event) => { const id = event.target.value || null; setEntryId(id); setDrilldownPath([]); if (fullMode) setGraphMode('flow'); send({ type: 'setEntry', functionId: id }); }}><option value="">No root selected</option>{entryFunctionsSorted.map((fn) => <option key={fn.id} value={fn.id}>{fn.qualifiedName} · {fn.file}{snapshot.entryPoints.some((entry) => entry.id === fn.id) ? ' · auto' : ''}</option>)}</select></label>
                  <div className="graph-view-switch" role="group" aria-label="Graph view">
                    {hasComponents ? <button type="button" className={componentMode ? 'active' : ''} onClick={() => changeGraphMode('components')}>Components</button> : null}
                    <button type="button" className={graphMode === 'flow' ? 'active' : ''} onClick={() => changeGraphMode('flow')}>High-level flow</button>
                    <button type="button" className={fullMode ? 'active' : ''} onClick={() => changeGraphMode('full')}>Full call graph</button>
                  </div>
                  {componentMode ? (
                    <div className="optional-view-controls">
                      <label className="checkbox-field"><input type="checkbox" checked={showDataFlow} onChange={(event) => setShowDataFlow(event.target.checked)} /><span>Data flow</span></label>
                      {showDataFlow ? <label className="relationship-filter"><span>Relationship filter</span><select value={relationshipFilter} onChange={(event) => setRelationshipFilter(event.target.value as RelationshipFilter)}><option value="all">All static relationships</option><option value="props">Props</option><option value="return">Returned JSX</option><option value="emit">Callback emissions</option><option value="unresolved">Unresolved JSX</option></select></label> : null}
                    </div>
                  ) : null}
                  {graphMode === 'flow' ? <label className="checkbox-field"><input type="checkbox" checked={focusEntry} onChange={(event) => { setFocusEntry(event.target.checked); setDrilldownPath([]); }} /><span>Focus selected entry</span></label> : <span className="badge">{componentMode ? showDataFlow ? 'Data flow · opt-in' : 'Components only' : 'Full graph'}</span>}
                  {fullMode && collapsedFiles.size > 0 ? <button type="button" className="text-button" onClick={() => setCollapsedFiles(new Set())}>Expand all files</button> : null}
                </section>
                {selectedEntry && graphMode === 'flow' && drilldownPath.length === 0 ? <div className="entry-reason"><span className="badge">auto entry</span>{selectedEntry.reason}</div> : null}
                {search ? <div className="search-results"><strong>{searchResults.length}{searchResults.length === 8 ? '+' : ''} matches</strong>{searchResults.map((fn) => <button type="button" key={fn.id} onClick={() => selectFunction(fn)}><code>{fn.qualifiedName}</code><span>{fn.file}:{fn.startLine}</span></button>)}</div> : null}
                {graphMode === 'flow' && drilldownPath.length > 0 ? (
                  <nav className="flow-breadcrumbs" aria-label={componentMode ? 'Component breadcrumbs' : 'Flow breadcrumbs'}>
                    <button type="button" className="text-button" onClick={() => { setDrilldownPath([]); setSelectedId(componentMode ? componentView?.rootId ?? entryId : entryId); }}>Overview</button>
                    {drilldownPath.map((id, index) => {
                      const fn = snapshot.functions.find((candidate) => candidate.id === id);
                      return <span key={`${id}-${index}`}><span aria-hidden="true"> / </span><button type="button" className="text-button" onClick={() => { setDrilldownPath((current) => current.slice(0, index + 1)); setSelectedId(id); }}>{fn?.name ?? id}</button></span>;
                    })}
                  </nav>
                ) : null}
                {componentMode && !showDataFlow && componentView?.summary ? <div className="composition-summary"><span className="section-label">Composition</span><p>{componentView.summary}</p></div> : null}
                <div className="graph-legend">
                  <span className="badge">{fullMode ? 'Full call graph' : componentMode ? showDataFlow ? 'Static data flow' : drilldownPath.length > 0 ? 'Component detail' : 'Component structure' : drilldownPath.length > 0 ? 'Flow detail' : 'High-level flow'}</span>
                  <span className="muted">{fullMode ? `${snapshot.functions.length} functions` : componentMode ? showDataFlow ? `${snapshot.dataFlow?.length ?? 0} static edges · unresolved JSX listed separately` : `${Math.max(0, (componentView?.functions.length ?? 1) - 1)} direct connections${componentView?.unresolvedCount ? ` · ${componentView.unresolvedCount} hidden unresolved` : ''}` : 'Source-ordered outline · select a call to explore its target'}</span>
                  {componentMode ? showDataFlow ? <><span className="badge">static only</span><span className="muted">AI suggestions stay separate; unresolved JSX has no target</span></> : <><span><i className="legend-line render" />renders</span><span className="muted">Hooks and utility calls hidden</span></> : graphMode === 'flow' ? <><span><i className="legend-start" />start / end</span><span><i className="legend-decision" />decision</span><span><i className="legend-line ai" />AI-reviewed</span><span><i className="legend-line unknown" />unresolved</span></> : <><span><i className="legend-line static" />static call</span><span><i className="legend-line ai" />AI-guessed</span><span><i className="legend-line unknown" />unknown</span></>}
                  <span className="muted">Click a card to explore · Open in editor from details</span>
                </div>
                {graphMode === 'flow' && flowView?.truncated ? <div className="flow-limit-note">This level is limited to keep the view responsive. Use search or drill into a card to explore more.</div> : null}
                {componentMode && !showDataFlow && componentView?.truncated ? <div className="flow-limit-note">This component level is limited to keep the map readable. Drill into a component to explore its children.</div> : null}
                {componentMode && !showDataFlow && componentView?.unresolvedCount ? <div className="flow-limit-note">External or unresolved JSX elements are hidden instead of being shown as unknown cards.</div> : null}
                {fullMode && collapsedFiles.size > 0 ? <div className="flow-limit-note">Large full graph: file groups start collapsed. Expand only the files you need, or return to a focused view.</div> : null}
                {componentMode ? showDataFlow ? (
                  <DataFlowView
                    snapshot={snapshot}
                    rootId={selectedFunction && isComponentFunction(selectedFunction) ? selectedFunction.id : componentView?.rootId ?? entryId}
                    filter={relationshipFilter}
                    onSelect={(fn) => setSelectedId(fn.id)}
                    onJump={(fn) => send({ type: 'jump', functionId: fn.id })}
                  />
                ) : (
                  <ComponentTree
                    snapshot={snapshot}
                    relationIndex={componentIndex ?? undefined}
                    root={componentView?.functions[0]}
                    selectedId={selectedId}
                    cursorId={cursorId}
                    search={search}
                    onSelect={(fn) => setSelectedId(fn.id)}
                    onJump={(fn) => send({ type: 'jump', functionId: fn.id })}
                  />
                ) : graphFunctions.length === 0 ? <section className="card empty-state"><h2>No named functions found</h2><p>The files were parsed, but no supported named declarations were found in this view.</p></section> : graphMode === 'flow' ? (
                  <HighLevelFlow
                    snapshot={snapshot}
                    rootId={flowView?.rootId ?? entryId ?? flowView?.functions[0]?.id ?? null}
                    selectedId={selectedId}
                    cursorId={cursorId}
                    search={search}
                    onSelect={(fn) => setSelectedId(fn.id)}
                    onDrillDown={drilldownFunction}
                    onJump={(fn) => send({ type: 'jump', functionId: fn.id })}
                  />
                ) : <div className="graph-canvas-card"><GraphCanvas snapshot={snapshot} functions={graphFunctions} edges={graphEdges} mode={graphMode} selectedId={selectedId} cursorId={cursorId} entryId={graphEntryId} search={search} collapsedFiles={collapsedFiles} onSelect={drilldownFunction} onToggleFile={toggleFile} /></div>}
                <FunctionDetails fn={selectedFunction} snapshot={snapshot} aiStatus={aiStatus} descriptions={descriptions} structureMode={componentMode} compositionSummary={componentMode ? componentView?.summary : undefined} onJump={(fn) => send({ type: 'jump', functionId: fn.id })} onDescribe={(id) => send({ type: 'describe', functionId: id })} onResolve={(callId) => send({ type: 'resolve', callId })} onReview={(callId, accepted) => send({ type: 'reviewAiSuggestion', callId, accepted })} />
              </div>
            ) : null}
            {tab === 'libraries' ? <LibrariesPanel snapshot={snapshot} /> : null}
            {tab === 'summary' ? <SummaryPanel snapshot={snapshot} aiSummary={aiSummary} aiStatus={aiStatus} onSummarize={() => send({ type: 'summarize' })} /> : null}
          </>
        )}
      </main>
    </div>
  );
}
