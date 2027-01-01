import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { ParserEngine } from '../src/parser/engine';
import { RepositoryModel } from '../src/model';

const wasm = path.resolve(__dirname, '../parser-wasm');

it('does not exceed the file budget when a new file is saved', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemap-incremental-'));
  try {
    const first = path.join(root, 'first.js');
    const second = path.join(root, 'second.js');
    await fs.writeFile(first, 'export function first() { return 1; }\n');
    await fs.writeFile(second, 'export function second() { return 2; }\n');
    const model = new RepositoryModel(new ParserEngine(wasm), 1);
    await model.scan([root]);
    expect(model.snapshot().summary.fileCount).toBe(1);
    expect(await model.updateFile(second)).toBe(false);
    expect(model.snapshot().summary.fileCount).toBe(1);
    expect(await model.updateFile(first)).toBe(true);
    expect(model.getParseCount(first)).toBe(2);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
