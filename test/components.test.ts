import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ParserEngine } from '../src/parser/engine';
import { parseFile } from '../src/parser/parseFile';
import { makeSnapshot } from '../src/graph';
import { RepositoryModel } from '../src/model';
import { getComponentView } from '../webview/components';
import type { ParsedFile } from '../src/types';

const wasm = path.resolve(__dirname, '../parser-wasm');

async function parseTsx(engine: ParserEngine, relativePath: string, source: string): Promise<ParsedFile> {
  return parseFile(engine, {
    absolutePath: path.join('/repo', relativePath),
    relativePath,
    root: '/repo',
    language: 'tsx'
  }, source);
}

describe('component composition view', () => {
  it('shows rendered components and labels, not hooks or unknown utility calls', async () => {
    const model = new RepositoryModel(new ParserEngine(wasm), 500);
    const snapshot = await model.scan([path.resolve(__dirname, 'fixtures/react')]);
    const app = snapshot.functions.find((fn) => fn.name === 'App');
    const card = snapshot.functions.find((fn) => fn.name === 'Card');
    const renderApp = snapshot.functions.find((fn) => fn.name === 'renderApp');
    expect(app).toBeDefined();
    expect(card).toBeDefined();
    expect(renderApp?.isComponent).toBe(false);

    const view = getComponentView(snapshot, { entryId: app!.id, path: [] });
    expect(view.functions.map((fn) => fn.name)).toContain('App');
    expect(view.functions.map((fn) => fn.name)).toContain('Child');
    expect(view.functions.map((fn) => fn.name)).toContain('Card');
    expect(view.functions.map((fn) => fn.name)).not.toContain('renderApp');
    expect(view.edges.every((edge) => edge.kind === 'render' && !edge.unknown)).toBe(true);
    expect(view.edges.map((edge) => edge.label)).toEqual(expect.arrayContaining(['renders Child', 'renders Card']));
    expect(view.summary).toContain('App renders');
    expect(view.edges.some((edge) => edge.label?.includes('useContext') || edge.label?.includes('useEffect'))).toBe(false);

    const detail = getComponentView(snapshot, { entryId: app!.id, path: [app!.id, card!.id] });
    expect(detail.functions[0]?.name).toBe('Card');
    expect(detail.functions.map((fn) => fn.name)).toContain('Child');
    expect(detail.summary).toBe('Card renders Child');
  }, 15000);

  it('resolves default and export-list component declarations', async () => {
    const engine = new ParserEngine(wasm);
    const app = await parseTsx(engine, 'src/App.tsx', `
      import Sidebar from './Sidebar';
      import { RenamedCard } from './Card';
      export function App() {
        const value = useContext(valueContext);
        return <main><Sidebar /><RenamedCard /></main>;
      }
    `);
    const sidebar = await parseTsx(engine, 'src/Sidebar.tsx', `
      function Sidebar() { return <div>sidebar</div>; }
      export default Sidebar;
    `);
    const card = await parseTsx(engine, 'src/Card.tsx', `
      const Card = () => <section>card</section>;
      export { Card as RenamedCard };
    `);
    const snapshot = makeSnapshot([app, sidebar, card], [], false);
    const appFunction = snapshot.functions.find((fn) => fn.name === 'App');
    const sidebarFunction = snapshot.functions.find((fn) => fn.name === 'Sidebar');
    const cardFunction = snapshot.functions.find((fn) => fn.name === 'Card');
    expect(snapshot.edges.some((edge) => edge.source === appFunction?.id && edge.target === sidebarFunction?.id)).toBe(true);
    expect(snapshot.edges.some((edge) => edge.source === appFunction?.id && edge.target === cardFunction?.id)).toBe(true);

    const view = getComponentView(snapshot, { entryId: appFunction?.id ?? null, path: [] });
    expect(view.functions.map((fn) => fn.name)).toEqual(expect.arrayContaining(['App', 'Sidebar', 'Card']));
    expect(view.edges.every((edge) => edge.kind === 'render' && !edge.unknown)).toBe(true);
    expect(view.edges.some((edge) => edge.label?.includes('useContext'))).toBe(false);
  }, 15000);

  it('uses a unique fallback for barrel files but never guesses external imports', async () => {
    const engine = new ParserEngine(wasm);
    const sidebar = await parseTsx(engine, 'src/Sidebar.tsx', `export function Sidebar() { return <aside />; }`);
    const barrelApp = await parseTsx(engine, 'src/BarrelApp.tsx', `
      import { Sidebar } from './barrel';
      export function BarrelApp() { return <Sidebar />; }
    `);
    const barrel = await parseTsx(engine, 'src/barrel.tsx', `export { Sidebar } from './Sidebar';`);
    const barrelSnapshot = makeSnapshot([barrelApp, barrel, sidebar], [], false);
    const barrelAppFunction = barrelSnapshot.functions.find((fn) => fn.name === 'BarrelApp');
    const barrelView = getComponentView(barrelSnapshot, { entryId: barrelAppFunction?.id ?? null, path: [] });
    expect(barrelView.functions.map((fn) => fn.name)).toEqual(['BarrelApp', 'Sidebar']);

    const externalApp = await parseTsx(engine, 'src/ExternalApp.tsx', `
      import { Sidebar } from 'some-library';
      export function ExternalApp() { return <Sidebar />; }
    `);
    const externalSnapshot = makeSnapshot([externalApp, sidebar], [], false);
    const externalAppFunction = externalSnapshot.functions.find((fn) => fn.name === 'ExternalApp');
    const externalView = getComponentView(externalSnapshot, { entryId: externalAppFunction?.id ?? null, path: [] });
    expect(externalView.functions.map((fn) => fn.name)).toEqual(['ExternalApp']);
    expect(externalView.edges).toHaveLength(0);
    expect(externalView.unresolvedCount).toBe(1);
  }, 15000);

  it('keeps components from both sides of a conditional JSX expression', async () => {
    const engine = new ParserEngine(wasm);
    const app = await parseTsx(engine, 'src/App.tsx', `
      import { Sidebar } from './Sidebar';
      import { ChatInput } from './ChatInput';
      import { ViewNote } from './ViewNote';
      export function App() {
        const ready = true;
        return <main>{ready ? <Sidebar /> : <ChatInput />}<ViewNote /></main>;
      }
    `);
    const sidebar = await parseTsx(engine, 'src/Sidebar.tsx', `export function Sidebar() { return <aside />; }`);
    const chat = await parseTsx(engine, 'src/ChatInput.tsx', `export function ChatInput() { return <input />; }`);
    const note = await parseTsx(engine, 'src/ViewNote.tsx', `export function ViewNote() { return <article />; }`);
    const snapshot = makeSnapshot([app, sidebar, chat, note], [], false);
    const appFunction = snapshot.functions.find((fn) => fn.name === 'App');
    const view = getComponentView(snapshot, { entryId: appFunction?.id ?? null, path: [] });
    expect(view.functions.map((fn) => fn.name)).toEqual(expect.arrayContaining(['App', 'Sidebar', 'ChatInput', 'ViewNote']));
    expect(view.edges).toHaveLength(3);
  }, 15000);

  it('does not attribute a child component to its parent render boundary', async () => {
    const engine = new ParserEngine(wasm);
    const app = await parseTsx(engine, 'src/App.tsx', `
      import { Sidebar } from './Sidebar';
      export function App() { return <div><Sidebar /></div>; }
    `);
    const sidebar = await parseTsx(engine, 'src/Sidebar.tsx', `
      import { Child } from './Child';
      export function Sidebar() { return <aside><Child /></aside>; }
    `);
    const child = await parseTsx(engine, 'src/Child.tsx', `
      export function Child() { return <span>child</span>; }
    `);
    const snapshot = makeSnapshot([app, sidebar, child], [], false);
    const appFunction = snapshot.functions.find((fn) => fn.name === 'App');
    const sidebarFunction = snapshot.functions.find((fn) => fn.name === 'Sidebar');
    const appView = getComponentView(snapshot, { entryId: appFunction?.id ?? null, path: [] });
    expect(appView.functions.map((fn) => fn.name)).toEqual(['App', 'Sidebar']);
    const sidebarView = getComponentView(snapshot, { entryId: appFunction?.id ?? null, path: [appFunction!.id, sidebarFunction!.id] });
    expect(sidebarView.functions.map((fn) => fn.name)).toEqual(['Sidebar', 'Child']);
  }, 15000);
});
