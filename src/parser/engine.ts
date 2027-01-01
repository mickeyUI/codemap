import path from 'node:path';
import { existsSync } from 'node:fs';
import Parser from 'web-tree-sitter';
import type { SourceLanguage } from '../types';

const GRAMMAR: Record<SourceLanguage, string> = {
  python: 'python',
  javascript: 'javascript',
  jsx: 'javascript',
  typescript: 'typescript',
  tsx: 'tsx'
};

let initialization: Promise<void> | undefined;
const languageLoads = new Map<string, Promise<Parser.Language>>();

/**
 * Owns the WASM parser and caches immutable language objects. A fresh Parser is
 * used for each file so one file's language can never leak into another file.
 */
export class ParserEngine {
  constructor(private readonly wasmDirectory: string) {}

  async initialize(): Promise<void> {
    if (!initialization) {
      initialization = Parser.init({
        locateFile: (fileName: string) => path.join(this.wasmDirectory, fileName)
      }).catch((error: unknown) => {
        initialization = undefined;
        throw error;
      });
    }
    await initialization;
  }

  async parse(source: string, language: SourceLanguage): Promise<Parser.Tree> {
    await this.initialize();
    const grammar = GRAMMAR[language];
    const languagePath = path.join(this.wasmDirectory, `tree-sitter-${grammar}.wasm`);
    // Loading a grammar is relatively expensive. Reuse the immutable language
    // object across files while keeping a fresh Parser for each syntax tree.
    const cacheKey = `${path.resolve(this.wasmDirectory)}\0${grammar}`;
    let languageLoad = languageLoads.get(cacheKey);
    if (!languageLoad) {
      languageLoad = Parser.Language.load(languagePath).catch((error: unknown) => {
        languageLoads.delete(cacheKey);
        throw error;
      });
      languageLoads.set(cacheKey, languageLoad);
    }
    const parsedLanguage = await languageLoad;
    const parser = new Parser();
    try {
      parser.setLanguage(parsedLanguage);
      const tree = parser.parse(source);
      if (!tree) {
        throw new Error(`The ${language} parser returned no syntax tree.`);
      }
      return tree;
    } finally {
      parser.delete();
    }
  }
}

export function defaultWasmDirectory(): string {
  // This covers both the bundled extension (out/) and Vitest (src/parser/).
  const candidates = [
    path.resolve(__dirname, '../parser-wasm'),
    path.resolve(__dirname, '../../parser-wasm'),
    path.resolve(process.cwd(), 'parser-wasm')
  ];
  // The caller can provide an explicit directory in tests or a packaged install.
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}
