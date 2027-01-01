import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { ParserEngine } from '../src/parser/engine';
import { RepositoryModel } from '../src/model';

it('scans 500 source files without executing their bodies', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemap-scale-'));
  try {
    await Promise.all(Array.from({ length: 500 }, (_, index) => fs.writeFile(
      path.join(root, `module-${index}.js`),
      `export function run${index}() {\n  throw new Error('scanned code must never execute');\n}\n`
    )));
    const model = new RepositoryModel(new ParserEngine(path.resolve(__dirname, '../parser-wasm')));
    const snapshot = await model.scan([root]);
    expect(snapshot.summary.fileCount).toBe(500);
    expect(snapshot.summary.functionCount).toBe(500);
    expect(snapshot.truncated).toBe(false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}, 30000);
