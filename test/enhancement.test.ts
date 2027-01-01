import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ParserEngine } from '../src/parser/engine';
import { parseFile } from '../src/parser/parseFile';
import { makeSnapshot } from '../src/graph';
import { RepositoryModel } from '../src/model';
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

describe('JSX semantics and static data flow', () => {
  it('extracts attributes, spreads, props, state, hooks, returns, and emits', async () => {
    const engine = new ParserEngine(wasm);
    const file = await parseTsx(engine, 'src/Card.tsx', `
      export function Card({ title, count = 1, ...rest }: { title: string; count?: number }) {
        const [open, setOpen] = useState(false);
        useEffect(() => { document.title = title; }, [title]);
        return <section><Child title={title} {...rest} onSelect={() => setOpen(true)} disabled /></section>;
      }
      export function Child(props: { title: string }) { return <div>{props.title}</div>; }
      export function Optional({ title }: { title?: string }) { return <div>{title}</div>; }
      export function Wrapper() { return <Child />; }
    `);
    const card = file.functions.find((fn) => fn.name === 'Card');
    expect(card?.component?.props.map((prop) => prop.name)).toEqual(expect.arrayContaining(['title', 'count', '...rest']));
    expect(card?.component?.props.find((prop) => prop.name === 'count')?.defaultValue).toBe('1');
    expect(card?.component?.state.map((state) => state.name)).toContain('open');
    expect(card?.component?.hooks.map((hook) => hook.name)).toEqual(expect.arrayContaining(['useState', 'useEffect']));
    expect(card?.component?.returns.length).toBeGreaterThan(0);
    expect(card?.component?.emits.map((emit) => emit.name)).toContain('onSelect');
    const childNode = card?.renderTree?.children[0];
    expect(childNode?.tag).toBe('Child');
    expect(childNode?.attributes?.map((attribute) => attribute.name)).toEqual(expect.arrayContaining(['title', '...rest', 'onSelect', 'disabled']));
    expect(childNode?.attributes?.find((attribute) => attribute.name === '...rest')?.kind).toBe('spread');
    const optional = file.functions.find((fn) => fn.name === 'Optional');
    expect(optional?.component?.props[0]?.required).toBe(false);
    const wrapper = file.functions.find((fn) => fn.name === 'Wrapper');
    expect(wrapper?.component?.children.map((child) => child.tag)).toEqual(['Child']);
  }, 15000);

  it('derives props, return, and callback edges only from resolved JSX', async () => {
    const engine = new ParserEngine(wasm);
    const app = await parseTsx(engine, 'src/App.tsx', `
      import { Child } from './Child';
      import { External } from 'external-package';
      export function App({ show }: { show: boolean }) {
        const handleSelect = () => undefined;
        return <main>{show ? <Child title="hello" {...props} onSelect={handleSelect} /> : null}<External /></main>;
      }
    `);
    const child = await parseTsx(engine, 'src/Child.tsx', `export function Child(props: { title: string }) { return <div>{props.title}</div>; }`);
    const snapshot = makeSnapshot([app, child], [], false);
    const appFunction = snapshot.functions.find((fn) => fn.name === 'App');
    const childFunction = snapshot.functions.find((fn) => fn.name === 'Child');
    const childCall = snapshot.callSites.find((call) => call.raw === 'Child');
    expect(childCall?.status).toBe('resolved');
    expect(childCall?.targetId).toBe(childFunction?.id);
    expect(childCall?.possible).toBe(true);
    expect(snapshot.dataFlow?.some((edge) => edge.kind === 'props' && edge.sourceId === appFunction?.id && edge.targetId === childFunction?.id && edge.confidence === 'possible')).toBe(true);
    expect(snapshot.dataFlow?.some((edge) => edge.kind === 'return' && edge.sourceId === childFunction?.id && edge.targetId === appFunction?.id)).toBe(true);
    expect(snapshot.dataFlow?.some((edge) => edge.kind === 'emit' && edge.sourceId === childFunction?.id && edge.targetId === appFunction?.id)).toBe(true);
    const externalCall = snapshot.callSites.find((call) => call.raw === 'External');
    expect(externalCall?.status).toBe('unknown');
    expect(externalCall?.targetId).toBeUndefined();
    expect(snapshot.dataFlow?.some((edge) => edge.tag === 'External')).toBe(false);
  }, 15000);
});

describe('re-export resolution and uncertainty', () => {
  it('follows named, star, and namespace re-exports through a barrel', async () => {
    const engine = new ParserEngine(wasm);
    const app = await parseTsx(engine, 'src/App.tsx', `
      import { RenamedChild, Other, Nested } from './barrel';
      export function App() { return <main><RenamedChild /><Other /><Nested.Nested /></main>; }
    `);
    const barrel = await parseTsx(engine, 'src/barrel.ts', `
      export { Child as RenamedChild } from './Child';
      export * from './Other';
      export * as Nested from './Nested';
    `);
    const child = await parseTsx(engine, 'src/Child.tsx', `export function Child() { return <div />; }`);
    const other = await parseTsx(engine, 'src/Other.tsx', `export function Other() { return <div />; }`);
    const nested = await parseTsx(engine, 'src/Nested.tsx', `export function Nested() { return <div />; }`);
    const snapshot = makeSnapshot([app, barrel, child, other, nested], [], false);
    for (const name of ['RenamedChild', 'Other', 'Nested.Nested']) {
      const call = snapshot.callSites.find((candidate) => candidate.raw === name);
      expect(call?.status, name).toBe('resolved');
      expect(call?.targetId).toBeDefined();
    }
    expect(snapshot.callSites.find((call) => call.raw === 'RenamedChild')?.targetId).toBe(snapshot.functions.find((fn) => fn.name === 'Child')?.id);
    expect(snapshot.callSites.find((call) => call.raw === 'Nested.Nested')?.targetId).toBe(snapshot.functions.find((fn) => fn.name === 'Nested')?.id);
  }, 15000);

  it('does not derive static data flow from an AI-reviewed JSX target', async () => {
    const engine = new ParserEngine(wasm);
    const app = await parseTsx(engine, 'src/App.tsx', `import { Child } from './missing'; export function App() { return <Child title="x" />; }`);
    const child = await parseTsx(engine, 'src/Child.tsx', `export function Child(props: { title: string }) { return <div>{props.title}</div>; }`);
    const base = makeSnapshot([app, child], [], false);
    const call = base.callSites.find((candidate) => candidate.raw === 'Child')!;
    const target = base.functions.find((fn) => fn.name === 'Child')!;
    expect(call.status).toBe('unknown');
    const reviewed = makeSnapshot([app, child], [], false, new Map([[call.id, target.id]]));
    expect(reviewed.callSites.find((candidate) => candidate.id === call.id)?.aiGuessed).toBe(true);
    expect(reviewed.edges.some((edge) => edge.target === target.id && edge.aiGuessed && edge.kind === 'render')).toBe(true);
    expect(reviewed.dataFlow?.some((edge) => edge.tag === 'Child')).toBe(false);
  }, 15000);

  it('leaves ambiguous star exports explicitly unknown', async () => {
    const engine = new ParserEngine(wasm);
    const app = await parseTsx(engine, 'src/App.tsx', `import { Same } from './barrel'; export function App() { return <Same />; }`);
    const barrel = await parseTsx(engine, 'src/barrel.ts', `export * from './A'; export * from './B';`);
    const a = await parseTsx(engine, 'src/A.tsx', `export function Same() { return <div />; }`);
    const b = await parseTsx(engine, 'src/B.tsx', `export function Same() { return <span />; }`);
    const snapshot = makeSnapshot([app, barrel, a, b], [], false);
    const call = snapshot.callSites.find((candidate) => candidate.raw === 'Same');
    expect(call?.status).toBe('unknown');
    expect(call?.targetId).toBeUndefined();
    expect(call?.reason).toContain('Ambiguous');
    expect(snapshot.edges.some((edge) => edge.target === snapshot.functions.find((fn) => fn.name === 'Same' && fn.file === 'src/A.tsx')?.id)).toBe(false);
    expect(snapshot.dataFlow?.some((edge) => edge.tag === 'Same')).toBe(false);
  }, 15000);
});

describe('AI review trust boundary', () => {
  it('keeps suggestions pending until accepted and clears reviewed edges on clear', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemap-ai-review-'));
    try {
      await fs.writeFile(path.join(root, 'app.js'), `export function App() { return mystery(); }\n`);
      await fs.writeFile(path.join(root, 'target.js'), `export function Target() { return 1; }\n`);
      const model = new RepositoryModel(new ParserEngine(wasm));
      await model.scan([root]);
      const target = model.snapshot().functions.find((fn) => fn.name === 'Target')!;
      const call = model.snapshot().callSites.find((candidate) => candidate.raw === 'mystery')!;
      expect(call.status).toBe('unknown');
      expect(model.stageAiResolution(call.id, target.id, 'test suggestion')).toBeDefined();
      expect(model.snapshot().aiSuggestions).toHaveLength(1);
      expect(model.snapshot().callSites.find((candidate) => candidate.id === call.id)?.status).toBe('unknown');
      expect(model.reviewAiSuggestion(call.id, false)).toBe(true);
      expect(model.snapshot().aiSuggestions ?? []).toHaveLength(0);
      expect(model.snapshot().callSites.find((candidate) => candidate.id === call.id)?.status).toBe('unknown');
      model.stageAiResolution(call.id, target.id, 'test suggestion');
      expect(model.reviewAiSuggestion(call.id, true)).toBe(true);
      const accepted = model.snapshot();
      expect(accepted.callSites.find((candidate) => candidate.id === call.id)?.aiGuessed).toBe(true);
      expect(accepted.edges.some((edge) => edge.aiGuessed && edge.target === target.id)).toBe(true);
      model.clearAiResolutions();
      expect(model.snapshot().callSites.find((candidate) => candidate.id === call.id)?.status).toBe('unknown');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 15000);
});
