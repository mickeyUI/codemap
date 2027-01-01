import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isPathIgnored, scanWorkspace } from '../src/scanner';

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe('workspace scanner', () => {
  it('honors gitignore, nested ignore files, and skipped directories', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemap-scan-'));
    temporary.push(root);
    await fs.writeFile(path.join(root, '.gitignore'), 'ignored.ts\n*.log\n');
    await fs.writeFile(path.join(root, 'keep.ts'), 'export const keep = 1;\n');
    await fs.writeFile(path.join(root, 'ignored.ts'), 'export const ignored = 1;\n');
    await fs.writeFile(path.join(root, 'debug.log'), 'ignored');
    await fs.mkdir(path.join(root, 'node_modules'));
    await fs.writeFile(path.join(root, 'node_modules/dependency.ts'), 'export const no = 1;\n');
    await fs.mkdir(path.join(root, 'nested'));
    await fs.writeFile(path.join(root, 'nested/.gitignore'), 'local.ts\n');
    await fs.writeFile(path.join(root, 'nested/local.ts'), 'export const no = 1;\n');
    await fs.writeFile(path.join(root, 'nested/yes.ts'), 'export const yes = 1;\n');
    const result = await scanWorkspace([root]);
    expect(result.files.map((file) => file.relativePath).sort()).toEqual(['keep.ts', 'nested/yes.ts']);
    expect(await isPathIgnored(path.join(root, 'ignored.ts'), [root])).toBe(true);
    expect(await isPathIgnored(path.join(root, 'nested/local.ts'), [root])).toBe(true);
    expect(await isPathIgnored(path.join(root, 'nested/yes.ts'), [root])).toBe(false);
    expect(await isPathIgnored(path.join(root, 'node_modules/dependency.ts'), [root])).toBe(true);
  });

  it('honors nested negations without re-including an excluded parent directory', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemap-nested-ignore-'));
    temporary.push(root);
    await fs.writeFile(path.join(root, '.gitignore'), '*.ts\n');
    await fs.mkdir(path.join(root, 'nested'));
    await fs.writeFile(path.join(root, 'nested/.gitignore'), '!keep.ts\n');
    await fs.writeFile(path.join(root, 'nested/keep.ts'), 'export const keep = 1;\n');
    await fs.writeFile(path.join(root, 'nested/drop.ts'), 'export const drop = 1;\n');
    const result = await scanWorkspace([root]);
    expect(result.files.map((file) => file.relativePath)).toEqual(['nested/keep.ts']);
    expect(await isPathIgnored(path.join(root, 'nested/keep.ts'), [root])).toBe(false);
    expect(await isPathIgnored(path.join(root, 'nested/drop.ts'), [root])).toBe(true);

    await fs.writeFile(path.join(root, '.gitignore'), 'nested/\n');
    const excludedParent = await scanWorkspace([root]);
    expect(excludedParent.files).toHaveLength(0);
    expect(await isPathIgnored(path.join(root, 'nested/keep.ts'), [root])).toBe(true);
  });

  it('rejects symlinks during incremental checks and reports them during scans', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemap-symlink-'));
    temporary.push(root);
    await fs.writeFile(path.join(root, 'real.ts'), 'export const real = 1;\n');
    await fs.symlink(path.join(root, 'real.ts'), path.join(root, 'link.ts'));
    const result = await scanWorkspace([root]);
    expect(result.files.map((file) => file.relativePath)).toEqual(['real.ts']);
    expect(result.issues.some((issue) => issue.reason.includes('symbolic link'))).toBe(true);
    expect(await isPathIgnored(path.join(root, 'link.ts'), [root])).toBe(true);
  });

  it('reports unreadable ignore files without stopping discovery', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemap-ignore-error-'));
    temporary.push(root);
    await fs.mkdir(path.join(root, '.gitignore'));
    await fs.writeFile(path.join(root, 'keep.ts'), 'export const keep = 1;\n');
    const result = await scanWorkspace([root]);
    expect(result.files.map((file) => file.relativePath)).toContain('keep.ts');
    expect(result.issues.some((issue) => issue.reason.includes('Cannot read ignore file'))).toBe(true);
  });

  it('never follows symlinks and reports the file budget', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemap-budget-'));
    temporary.push(root);
    await fs.writeFile(path.join(root, 'a.ts'), 'export const a = 1;\n');
    await fs.writeFile(path.join(root, 'b.ts'), 'export const b = 1;\n');
    await fs.symlink(path.join(root, 'a.ts'), path.join(root, 'link.ts'));
    const result = await scanWorkspace([root], { maxFiles: 1 });
    expect(result.files).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });
});
