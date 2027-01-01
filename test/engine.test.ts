import path from 'node:path';
import { existsSync } from 'node:fs';
import Parser from 'web-tree-sitter';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultWasmDirectory, ParserEngine } from '../src/parser/engine';

const wasm = path.resolve(__dirname, '../parser-wasm');

afterEach(() => {
  vi.restoreAllMocks();
});

it('finds the bundled parser assets from the source test layout', () => {
  const directory = defaultWasmDirectory();
  expect(existsSync(directory)).toBe(true);
  expect(path.basename(directory)).toBe('parser-wasm');
});

it('loads a grammar once and reuses it for multiple parses', async () => {
  const engine = new ParserEngine(wasm);
  await engine.initialize();
  const load = vi.spyOn(Parser.Language, 'load');
  await engine.parse('export function first() { return 1; }', 'javascript');
  await engine.parse('export function second() { return 2; }', 'javascript');
  expect(load).toHaveBeenCalledTimes(1);
});
