import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ParserEngine } from '../src/parser/engine';
import { RepositoryModel } from '../src/model';

const wasm = path.resolve(__dirname, '../parser-wasm');
const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

async function workspace(files: Record<string, string>, config?: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemap-prioritized-'));
  temporary.push(root);
  if (config) await fs.writeFile(path.join(root, 'tsconfig.json'), config);
  for (const [name, source] of Object.entries(files)) {
    const destination = path.join(root, name);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, source);
  }
  return root;
}

describe('prioritized static resolution', () => {
  it('resolves CommonJS exports, destructured requires, members, and re-exports', async () => {
    const root = await workspace({
      'src/object.js': `function foo() { return 1; }\nfunction bar() { return 2; }\nmodule.exports = { foo, bar: bar };\n`,
      'src/default.js': `function defaultFn() { return 1; }\nmodule.exports = defaultFn;\n`,
      'src/member.js': `function foo() { return 1; }\nfunction bar() { return 2; }\nexports.foo = foo;\nmodule.exports.bar = bar;\n`,
      'src/reexport.js': `module.exports = require('./default.js');\n`,
      'src/app.js': `const { foo, bar: renamed } = require('./object');\nconst defaultFn = require('./default');\nconst direct = require('./member').foo;\nconst ns = require('./member');\nconst re = require('./reexport');\nexport function app() { foo(); renamed(); defaultFn(); direct(); ns.bar(); re(); }\n`
    });
    const model = new RepositoryModel(new ParserEngine(wasm));
    const snapshot = await model.scan([root]);
    const app = snapshot.functions.find((fn) => fn.name === 'app');
    for (const [raw, target, file] of [
      ['foo', 'foo', 'src/object.js'],
      ['renamed', 'bar', 'src/object.js'],
      ['defaultFn', 'defaultFn', 'src/default.js'],
      ['direct', 'foo', 'src/member.js'],
      ['ns.bar', 'bar', 'src/member.js'],
      ['re', 'defaultFn', 'src/default.js']
    ] as const) {
      const call = snapshot.callSites.find((candidate) => candidate.raw === raw && candidate.sourceFunctionId === app?.id);
      expect(call?.status, raw).toBe('resolved');
      expect(call?.targetId).toBe(snapshot.functions.find((fn) => fn.name === target && fn.file === file)?.id);
    }
  }, 15000);

  it('indexes anonymous functions with explicit CommonJS export names', async () => {
    const root = await workspace({
      'src/default.js': `module.exports = function () { return 1; };\n`,
      'src/named.js': `exports.named = function () { return 2; };\n`,
      'src/app.js': `const defaultFn = require('./default');\nconst named = require('./named').named;\nexport function app() { defaultFn(); named(); }\n`
    });
    const model = new RepositoryModel(new ParserEngine(wasm));
    const snapshot = await model.scan([root]);
    const app = snapshot.functions.find((fn) => fn.name === 'app');
    for (const raw of ['defaultFn', 'named']) {
      const call = snapshot.callSites.find((candidate) => candidate.raw === raw && candidate.sourceFunctionId === app?.id);
      expect(call?.status, raw).toBe('resolved');
      expect(call?.targetId).toBeDefined();
    }
  }, 15000);

  it('does not resolve JavaScript imports to same-basename Python files', async () => {
    const root = await workspace({
      'src/foo.py': `def python_helper():\n    return 1\n`,
      'src/foo.ts': `export function typescriptHelper() { return 1; }\n`,
      'src/main.ts': `import { typescriptHelper } from './foo';\nexport function main() { return typescriptHelper(); }\n`
    });
    const model = new RepositoryModel(new ParserEngine(wasm));
    const snapshot = await model.scan([root]);
    const call = snapshot.callSites.find((candidate) => candidate.raw === 'typescriptHelper');
    expect(call?.status).toBe('resolved');
    expect(call?.targetId).toBe(snapshot.functions.find((fn) => fn.name === 'typescriptHelper')?.id);
  }, 15000);

  it('resolves static React wrappers and CommonJS namespace JSX', async () => {
    const root = await workspace({
      'src/Card.tsx': `export function Card(props: { title?: string }) { return <div>{props.title}</div>; }\nexport default Card;\n`,
      'src/ns.js': `function Card() { return null; }\nexports.Card = Card;\n`,
      'src/App.tsx': `
        import React, { memo, forwardRef, lazy } from 'react';
        import Card from './Card';
        const Memo = memo(Card);
        const Forward = forwardRef((props, ref) => <Card {...props} ref={ref} />);
        const Lazy = lazy(() => import('./Card'));
        const Dynamic = lazy(() => import(variable));
        const Computed = memo(getComponent());
        const NS = require('./ns');
        export function App() { return <><Memo /><Forward /><Lazy /><Dynamic /><Computed /><NS.Card /></>; }
      `
    });
    const model = new RepositoryModel(new ParserEngine(wasm));
    const snapshot = await model.scan([root]);
    const app = snapshot.functions.find((fn) => fn.name === 'App');
    const card = snapshot.functions.find((fn) => fn.name === 'Card' && fn.file === 'src/Card.tsx');
    const forward = snapshot.functions.find((fn) => fn.name === 'Forward');
    expect(forward?.isComponent).toBe(true);
    for (const [raw, target] of [['Memo', card?.id], ['Forward', forward?.id], ['Lazy', card?.id]] as const) {
      const call = snapshot.callSites.find((candidate) => candidate.raw === raw && candidate.sourceFunctionId === app?.id);
      expect(call?.status, raw).toBe('resolved');
      expect(call?.targetId).toBe(target);
    }
    const namespaceCall = snapshot.callSites.find((candidate) => candidate.raw === 'NS.Card' && candidate.sourceFunctionId === app?.id);
    expect(namespaceCall?.status).toBe('resolved');
    expect(namespaceCall?.targetId).toBe(snapshot.functions.find((fn) => fn.file === 'src/ns.js' && fn.name === 'Card')?.id);
    for (const raw of ['Dynamic', 'Computed']) {
      const call = snapshot.callSites.find((candidate) => candidate.raw === raw && candidate.sourceFunctionId === app?.id);
      expect(call?.status, raw).toBe('unknown');
      expect(call?.targetId).toBeUndefined();
    }
  }, 15000);

  it('keeps inherited path targets relative to their defining config', async () => {
    const root = await workspace({
      'config/src/lib.ts': `export function inheritedHelper() { return 1; }\n`,
      'src/main.ts': `import { inheritedHelper } from '@/lib';\nexport function main() { return inheritedHelper(); }\n`
    });
    await fs.mkdir(path.join(root, 'config'), { recursive: true });
    await fs.writeFile(path.join(root, 'config/tsconfig.base.json'), `{"compilerOptions":{"paths":{"@/*":["src/*"]}}}`);
    await fs.writeFile(path.join(root, 'tsconfig.json'), `{"extends":"./config/tsconfig.base.json"}`);
    const model = new RepositoryModel(new ParserEngine(wasm));
    const snapshot = await model.scan([root]);
    const call = snapshot.callSites.find((candidate) => candidate.raw === 'inheritedHelper');
    expect(call?.status).toBe('resolved');
    expect(call?.targetId).toBe(snapshot.functions.find((fn) => fn.name === 'inheritedHelper')?.id);
  }, 15000);

  it('resolves JSONC TypeScript paths without treating aliases as libraries', async () => {
    const root = await workspace({
      'src/lib.ts': `export function helper() { return 1; }\n`,
      'src/main.ts': `import { helper } from '@/lib';\nimport { missing } from '@/missing';\nexport function main() { return helper() + missing(); }\n`
    }, `{
      // JSONC is valid in tsconfig files.
      "compilerOptions": {
        "baseUrl": ".",
        "paths": { "@/*": ["src/*"], },
      },
    }`);
    const model = new RepositoryModel(new ParserEngine(wasm));
    const snapshot = await model.scan([root]);
    const main = snapshot.functions.find((fn) => fn.name === 'main');
    const helperCall = snapshot.callSites.find((call) => call.raw === 'helper' && call.sourceFunctionId === main?.id);
    const missingCall = snapshot.callSites.find((call) => call.raw === 'missing' && call.sourceFunctionId === main?.id);
    expect(helperCall?.status).toBe('resolved');
    expect(helperCall?.targetId).toBe(snapshot.functions.find((fn) => fn.name === 'helper')?.id);
    expect(missingCall?.status).toBe('unknown');
    expect(snapshot.libraries.some((library) => library.name.startsWith('@'))).toBe(false);
  }, 15000);
});
