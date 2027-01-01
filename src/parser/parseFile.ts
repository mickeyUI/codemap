import { createHash } from 'node:crypto';
import type { DiscoveredFile, ParsedFile } from '../types';
import { ParserEngine } from './engine';
import { extractFunctions } from './functions';
import { extractImports, extractReExports } from './imports';
import { extractCalls } from './calls';
import { loadModulePathAliases } from '../moduleResolution';
import { extractJsxAliases } from './wrappers';

/** Parse one file and return all static facts needed by the graph model. */
export async function parseFile(engine: ParserEngine, file: DiscoveredFile, source: string): Promise<ParsedFile> {
  const tree = await engine.parse(source, file.language);
  try {
    const pathAliases = await loadModulePathAliases(file);
    const functions = extractFunctions(tree, file, source);
    const imports = extractImports(tree, file);
    const reExports = extractReExports(tree, file);
    const jsxAliases = extractJsxAliases(tree, file);
    const { calls, topLevelCalls } = extractCalls(tree, file, functions);
    const lines = source.split(/\r?\n/).length;
    return {
      info: {
        file: file.relativePath,
        absolutePath: file.absolutePath,
        language: file.language,
        functionCount: functions.length,
        lineCount: lines,
        hash: createHash('sha256').update(source).digest('hex')
      },
      absolutePath: file.absolutePath,
      root: file.root,
      relativePath: file.relativePath,
      language: file.language,
      source,
      functions,
      calls,
      imports,
      reExports,
      ...(pathAliases.length > 0 ? { pathAliases } : {}),
      ...(jsxAliases.length > 0 ? { jsxAliases } : {}),
      topLevelCalls
    };
  } finally {
    tree.delete();
  }
}
