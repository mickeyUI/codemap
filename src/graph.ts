import path from 'node:path';
import { builtinModules } from 'node:module';
import type {
  CallSite,
  EntryPoint,
  GraphEdge,
  ImportRecord,
  LibraryInfo,
  ParsedFile,
  ProjectSnapshot,
  FunctionNode,
  ReExportRecord
} from './types';
import { toPosix } from './scanner';
import { inferDataFlow } from './dataFlow';
import { findMatchingPathAlias, matchModulePathAlias } from './moduleResolution';

const PYTHON_STDLIB = new Set([
  'abc', 'argparse', 'ast', 'asyncio', 'base64', 'collections', 'contextlib', 'copy', 'csv',
  'dataclasses', 'datetime', 'decimal', 'enum', 'functools', 'hashlib', 'heapq', 'hmac', 'http',
  'importlib', 'inspect', 'io', 'itertools', 'json', 'logging', 'math', 'multiprocessing', 'os',
  'pathlib', 'pickle', 'random', 're', 'shlex', 'shutil', 'signal', 'socket', 'sqlite3', 'ssl',
  'statistics', 'string', 'struct', 'subprocess', 'sys', 'tempfile', 'textwrap', 'threading',
  'time', 'traceback', 'types', 'typing', 'unittest', 'urllib', 'uuid', 'venv', 'warnings',
  'weakref', 'xml', 'zipfile', 'zlib'
]);
const NODE_BUILTINS = new Set(builtinModules.map((name) => name.replace(/^node:/, '')));

const LIBRARY_DESCRIPTIONS: Record<string, string> = {
  react: 'Builds user interfaces from reusable components.',
  'react-dom': 'Renders React components to web DOM.',
  express: 'Builds HTTP servers and middleware-based web APIs.',
  axios: 'Makes promise-based HTTP requests.',
  lodash: 'Provides utility functions for arrays, objects, and values.',
  numpy: 'Provides numerical arrays and linear-algebra operations.',
  pandas: 'Provides tabular data manipulation and analysis.',
  requests: 'Makes HTTP requests with a simple Python API.',
  fastapi: 'Builds typed Python web APIs.',
  flask: 'Builds Python web applications and APIs.',
  pytest: 'Runs and organizes Python tests.',
  typescript: 'Adds static types and tooling to JavaScript.',
  vite: 'Build tools and dev server for modern web projects.'
};

interface ResolutionContext {
  files: ParsedFile[];
  byAbsolute: Map<string, ParsedFile>;
  byFile: Map<string, ParsedFile>;
  functionsByFile: Map<string, FunctionNode[]>;
  functionsByName: Map<string, FunctionNode[]>;
  functionsByQualified: Map<string, FunctionNode[]>;
  importsByFile: Map<string, ImportRecord[]>;
}

function index(map: Map<string, FunctionNode[]>, key: string, fn: FunctionNode): void {
  const values = map.get(key) ?? [];
  values.push(fn);
  map.set(key, values);
}

function makeContext(files: ParsedFile[]): ResolutionContext {
  const context: ResolutionContext = {
    files,
    byAbsolute: new Map(),
    byFile: new Map(),
    functionsByFile: new Map(),
    functionsByName: new Map(),
    functionsByQualified: new Map(),
    importsByFile: new Map()
  };
  for (const file of files) {
    context.byAbsolute.set(path.resolve(file.absolutePath), file);
    context.byFile.set(file.info.file, file);
    context.functionsByFile.set(file.info.file, file.functions);
    context.importsByFile.set(file.info.file, file.imports);
    for (const fn of file.functions) {
      index(context.functionsByName, fn.name, fn);
      index(context.functionsByQualified, fn.qualifiedName, fn);
    }
  }
  return context;
}

function existingFile(candidate: string, context: ResolutionContext, language?: ParsedFile['language']): ParsedFile | undefined {
  const normalized = path.resolve(candidate);
  const compatible = (file: ParsedFile) => !language || (language === 'python' ? file.language === 'python' : file.language !== 'python');
  const direct = context.byAbsolute.get(normalized);
  if (direct && compatible(direct)) {
    return direct;
  }
  const extensions = language === 'python' ? ['.py'] : ['.ts', '.tsx', '.js', '.jsx'];
  for (const extension of extensions) {
    const withExtension = context.byAbsolute.get(`${normalized}${extension}`);
    if (withExtension && compatible(withExtension)) {
      return withExtension;
    }
  }
  for (const extension of extensions) {
    const indexFile = context.byAbsolute.get(path.join(normalized, `index${extension}`));
    if (indexFile && compatible(indexFile)) {
      return indexFile;
    }
  }
  // TypeScript commonly writes .js specifiers while the source is .ts.
  const parsed = path.parse(normalized);
  if (language === 'python' || (language && parsed.ext === '.py')) return undefined;
  for (const extension of extensions) {
    const replaced = context.byAbsolute.get(path.join(parsed.dir, `${parsed.name}${extension}`));
    if (replaced && compatible(replaced)) return replaced;
  }
  return undefined;
}

/** Resolve only relative JS imports and Python modules rooted at the workspace. */
export function resolveModuleFile(record: Pick<ImportRecord, 'file' | 'module' | 'isRelative'> | ReExportRecord, context: ResolutionContext): ParsedFile | undefined {
  if (!record.isRelative && record.file && !record.module) {
    return undefined;
  }
  const current = context.byFile.get(record.file);
  if (!current) {
    return undefined;
  }
  if (!record.isRelative && current.language !== 'python') {
    const alias = findMatchingPathAlias(current.pathAliases, record.module);
    if (!alias) return undefined;
    const wildcard = matchModulePathAlias(alias, record.module) ?? '';
    for (const target of alias.targets) {
      const resolved = existingFile(path.resolve(target.replace(/\*/g, wildcard)), context, current.language);
      if (resolved) return resolved;
    }
    return undefined;
  }
  let base: string;
  let modulePath: string;
  if (record.isRelative) {
    const dots = record.module.match(/^\.+/)?.[0].length ?? 0;
    base = path.dirname(current.absolutePath);
    for (let index = 1; index < dots; index += 1) {
      base = path.dirname(base);
    }
    const rest = record.module.slice(dots).replace(/^\/+/, '');
    modulePath = current.language === 'python' ? rest.replace(/\./g, '/') : rest;
  } else {
    base = current.root;
    modulePath = record.module.replace(/\./g, '/');
  }
  const candidate = path.resolve(base, modulePath);
  if (current.language === 'python') {
    const packageInit = context.byAbsolute.get(path.join(candidate, '__init__.py'));
    if (packageInit) return packageInit;
  }
  return existingFile(candidate, context, current.language);
}

function oneFunction(candidates: FunctionNode[]): { fn?: FunctionNode; reason?: string } {
  if (candidates.length === 1) {
    return { fn: candidates[0] };
  }
  if (candidates.length > 1) {
    return { reason: `Ambiguous name; ${candidates.length} definitions match.` };
  }
  return { reason: 'No matching definition was found.' };
}

function functionInFile(file: ParsedFile | undefined, name: string, requireExport: boolean, context: ResolutionContext): { fn?: FunctionNode; reason?: string } {
  if (!file) {
    return { reason: 'The imported module is not in the scanned source set.' };
  }
  const functions = context.functionsByFile.get(file.info.file) ?? [];
  const exact = functions.filter((fn) =>
    fn.qualifiedName === name || fn.name === name || fn.exportNames?.includes(name)
  );
  const exported = requireExport ? exact.filter((fn) => {
    if (fn.exportNames) return fn.exportNames.includes(name);
    return fn.isExported;
  }) : exact;
  if (exported.length !== exact.length && exact.length > 0) {
    return { reason: `Definition ${name} is not exported by ${file.info.file}.` };
  }
  return oneFunction(exported);
}

interface ExportResolution {
  fn?: FunctionNode;
  namespace?: ParsedFile;
  reason?: string;
}

function resolveExported(
  file: ParsedFile | undefined,
  name: string,
  context: ResolutionContext,
  seen: Set<string>
): ExportResolution {
  if (!file) return { reason: 'The imported module is not in the scanned source set.' };
  const key = `${file.info.file}\0${name}`;
  if (seen.has(key)) return { reason: `Circular re-export while resolving ${name}.` };
  seen.add(key);
  const functions = context.functionsByFile.get(file.info.file) ?? [];
  const local = functions.filter((fn) => {
    if (fn.exportNames) return fn.exportNames.includes(name);
    return fn.isExported && (fn.name === name || fn.qualifiedName === name || (name === 'default' && fn.isDefaultExport));
  });
  if (local.length === 1) return { fn: local[0] };
  if (local.length > 1) return { reason: `Ambiguous export ${name}; ${local.length} definitions match.` };

  const reExports = file.reExports ?? [];
  const named = reExports.filter((record) => record.kind === 'named' && record.exportedName === name);
  if (named.length === 1) {
    const record = named[0];
    const target = resolveModuleFile(record, context);
    if (!target) return { reason: `Cannot resolve re-export module ${record.module}.` };
    return resolveExported(target, record.importedName ?? name, context, seen);
  }
  if (named.length > 1) return { reason: `Ambiguous re-export ${name}; multiple sources match.` };

  const namespace = reExports.find((record) => record.kind === 'namespace' && record.exportedName === name);
  if (namespace) {
    const target = resolveModuleFile(namespace, context);
    return target ? { namespace: target } : { reason: `Cannot resolve namespace re-export ${namespace.module}.` };
  }

  // export * excludes the default export. Collect all matches so ambiguous
  // barrel files remain unknown instead of selecting an arbitrary definition.
  const starResults: ExportResolution[] = [];
  for (const record of reExports.filter((item) => item.kind === 'star')) {
    if (name === 'default') continue;
    const target = resolveModuleFile(record, context);
    if (!target) {
      starResults.push({ reason: `Cannot resolve re-export module ${record.module}.` });
      continue;
    }
    starResults.push(resolveExported(target, name, context, new Set(seen)));
  }
  // A ordinary "not exported" miss is expected for export *: another star
  // branch may provide the name. Missing modules, cycles, and ambiguous
  // branches are different: they make the result uncertain even if another
  // branch happens to contain a match.
  const failure = starResults.find((result) => result.reason && !result.reason.startsWith('Definition'));
  if (failure) return failure;
  const resolved = starResults.filter((result) => result.fn);
  const unique = new Map(resolved.map((result) => [result.fn!.id, result.fn!]));
  if (unique.size === 1) return { fn: unique.values().next().value };
  if (unique.size > 1) return { reason: `Ambiguous export ${name}; multiple re-exports match.` };
  const miss = starResults.find((result) => result.reason);
  if (miss) return miss;
  return { reason: `Definition ${name} is not exported by ${file.info.file}.` };
}

function resolveImport(record: ImportRecord, member: string | undefined, context: ResolutionContext): ExportResolution {
  const target = resolveModuleFile(record, context);
  const requireExport = context.byFile.get(record.file)?.language !== 'python';
  if (!requireExport) {
    // Keep the existing Python module/submodule rules separate from ES module
    // re-export resolution.
    const canTrySubmodule = record.importKind === 'named' && Boolean(record.importedName) && (
      !target || path.basename(target.absolutePath) === '__init__.py'
    );
    if (!target && !canTrySubmodule) return { reason: `Cannot resolve module ${record.module}.` };
    if (record.importKind === 'named') {
      if (!record.importedName) return { reason: 'The import does not name a function.' };
      const direct = target ? functionInFile(target, record.importedName, false, context) : { reason: `Cannot resolve module ${record.module}.` };
      if (direct.fn || !canTrySubmodule) return direct;
      const submoduleModule = /^\.+$/.test(record.module)
        ? `${record.module}${record.importedName}`
        : `${record.module}.${record.importedName}`;
      const submodule = resolveModuleFile({ ...record, module: submoduleModule, importedName: undefined }, context);
      return functionInFile(submodule, member ?? record.importedName, false, context);
    }
    if (!target) return { reason: `Cannot resolve module ${record.module}.` };
    if (record.importKind === 'module' && member) return functionInFile(target, member, false, context);
    return { reason: 'The Python import did not resolve to a function.' };
  }

  if (!target) return { reason: `Cannot resolve module ${record.module}.` };
  if (record.importKind === 'named') {
    if (!record.importedName) return { reason: 'The import does not name a function.' };
    // A named import can itself be a namespace re-export (`export * as NS`).
    if (member) {
      const namespace = resolveExported(target, record.importedName, context, new Set());
      if (namespace.namespace) return resolveExported(namespace.namespace, member, context, new Set());
      return { reason: `The imported member ${record.importedName}.${member} is not statically known.` };
    }
    return resolveExported(target, record.importedName, context, new Set());
  }
  if (record.importKind === 'default') {
    return member ? { reason: 'Members of a default import are not statically identifiable.' } : resolveExported(target, 'default', context, new Set());
  }
  if (record.importKind === 'require') {
    return member
      ? resolveExported(target, member, context, new Set())
      : resolveExported(target, 'default', context, new Set());
  }
  if (record.importKind === 'namespace' || record.importKind === 'module') {
    if (!member) return { reason: 'A module import needs a member, such as module.Component.' };
    return resolveExported(target, member, context, new Set());
  }
  return { reason: 'The import kind is not statically resolvable.' };
}

function resolveCall(
  raw: string,
  file: ParsedFile,
  sourceFunction: FunctionNode | undefined,
  context: ResolutionContext
): { fn?: FunctionNode; reason?: string } {
  const clean = raw.replace(/\s+/g, '');
  const parts = clean.split('.');
  const first = parts[0];
  const localFunctions = context.functionsByFile.get(file.info.file) ?? [];
  const imports = context.importsByFile.get(file.info.file) ?? [];

  if (parts.length === 1) {
    const local = oneFunction(localFunctions.filter((fn) => fn.name === clean));
    if (local.fn) {
      return { fn: local.fn, reason: '' };
    }
    const importRecord = imports.find((item) => item.localName === clean);
    if (importRecord) {
      const resolved = resolveImport(importRecord, undefined, context);
      return { fn: resolved.fn, reason: resolved.reason ?? 'The import did not resolve to a function.' };
    }
    if (local.reason) {
      return { reason: local.reason };
    }
    return { reason: 'No local definition or explicit import matches this call.' };
  }

  if ((first === 'this' || first === 'self') && sourceFunction) {
    const className = sourceFunction.qualifiedName.split('.').slice(0, -1).join('.');
    const targetName = className ? `${className}.${parts.slice(1).join('.')}` : parts.slice(1).join('.');
    return oneFunction(localFunctions.filter((fn) => fn.qualifiedName === targetName));
  }

  const importRecord = imports.find((item) => item.localName === first);
  if (importRecord) {
    const resolved = resolveImport(importRecord, parts.slice(1).join('.'), context);
    return { fn: resolved.fn, reason: resolved.reason ?? 'The imported member did not resolve.' };
  }

  const qualified = oneFunction(localFunctions.filter((fn) => fn.qualifiedName === clean));
  if (qualified.fn) {
    return { fn: qualified.fn, reason: '' };
  }
  if (qualified.reason && qualified.reason.startsWith('Ambiguous')) {
    return { reason: qualified.reason };
  }
  return { reason: 'The receiver type or imported member is not statically known.' };
}

function resolveJsxCall(
  raw: string,
  file: ParsedFile,
  sourceFunction: FunctionNode | undefined,
  context: ResolutionContext,
  seen: Set<string> = new Set()
): ExportResolution {
  const alias = file.jsxAliases?.find((candidate) => candidate.localName === raw);
  if (alias) {
    if (seen.has(alias.localName) || alias.targetName === raw) {
      return { reason: `Circular React wrapper alias for ${raw}.` };
    }
    const nextSeen = new Set(seen).add(alias.localName);
    if (alias.module) {
      const target = resolveModuleFile({ file: alias.file, module: alias.module, isRelative: alias.isRelative }, context);
      if (!target) return { reason: `Cannot resolve lazy component module ${alias.module}.` };
      const resolved = resolveExported(target, alias.importedName ?? 'default', context, new Set());
      return resolved.fn ? { fn: resolved.fn } : { reason: resolved.reason ?? `The lazy component ${raw} is not statically known.` };
    }
    if (alias.targetName) return resolveJsxCall(alias.targetName, file, sourceFunction, context, nextSeen);
  }
  return resolveCall(raw, file, sourceFunction, context);
}

export function unknownId(raw: string): string {
  return `unknown::${raw}`;
}

function isEntryFile(file: string): boolean {
  const base = path.posix.basename(file).toLowerCase();
  return ['main.py', 'app.py', '__main__.py', 'cli.py', 'main.ts', 'main.tsx', 'main.js', 'main.jsx',
    'app.ts', 'app.tsx', 'app.js', 'app.jsx', 'server.ts', 'server.js', 'index.ts', 'index.tsx', 'index.js', 'index.jsx', 'cli.ts', 'cli.js'].includes(base);
}

function entryReason(fn: FunctionNode): string | undefined {
  if (['main', 'run', 'start', 'bootstrap', 'serve', 'cli'].includes(fn.name)) {
    return 'Conventional entry-point name.';
  }
  if (isEntryFile(fn.file) && !fn.isComponent) {
    return 'Root function in an entry-like file.';
  }
  return undefined;
}

function makeEntries(
  functionsById: Map<string, FunctionNode>,
  functions: FunctionNode[],
  callSites: CallSite[],
  files: ParsedFile[],
  edges: GraphEdge[]
): EntryPoint[] {
  const entries = new Map<string, EntryPoint>();
  const add = (fn: FunctionNode, reason: string) => {
    if (!entries.has(fn.id)) {
      entries.set(fn.id, { id: fn.id, name: fn.qualifiedName, file: fn.file, reason, auto: true });
    }
  };
  for (const fn of functions) {
    const reason = entryReason(fn);
    if (reason) {
      add(fn, reason);
    }
  }
  const metadata = new Map<string, boolean>();
  for (const file of files) {
    for (const call of file.topLevelCalls) {
      metadata.set(`${call.file}:${call.line}:${call.raw}`, call.inMainGuard);
    }
  }
  for (const call of callSites) {
    if (call.sourceFunctionId !== null || !call.targetId) {
      continue;
    }
    const inMainGuard = metadata.get(`${call.file}:${call.line}:${call.raw}`) ?? false;
    if (inMainGuard || isEntryFile(call.file)) {
      const fn = functionsById.get(call.targetId);
      if (fn) {
        add(fn, inMainGuard ? 'Called from a Python __main__ guard.' : 'Called at top level in an entry-like file.');
      }
    }
  }
  const incoming = new Set(edges.filter((edge) => !edge.unknown).map((edge) => edge.target));
  for (const fn of functions) {
    if (!incoming.has(fn.id) && isEntryFile(fn.file) && !fn.isComponent) {
      add(fn, 'No incoming static call in an entry-like file.');
    }
  }
  return [...entries.values()].sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name)).slice(0, 30);
}

function libraryRoot(module: string, language: ParsedFile['language']): string {
  if (language === 'python') {
    return module.replace(/^\.+/, '').split('.')[0];
  }
  const clean = module.replace(/^node:/, '');
  if (clean.startsWith('@')) {
    return clean.split('/').slice(0, 2).join('/');
  }
  return clean.split('/')[0];
}

function libraryDescription(name: string): string {
  return LIBRARY_DESCRIPTIONS[name] ?? `Imported ${name}; its exact API is not inferred by static analysis.`;
}

export function collectLibraries(files: ParsedFile[], context: ResolutionContext): LibraryInfo[] {
  const libraries = new Map<string, LibraryInfo>();
  for (const file of files) {
    for (const record of file.imports) {
      if (record.isRelative || findMatchingPathAlias(file.pathAliases, record.module)) {
        continue;
      }
      const root = libraryRoot(record.module, file.language);
      if (!root || resolveModuleFile(record, context)) {
        continue;
      }
      const builtIn = file.language === 'python' ? PYTHON_STDLIB.has(root) : NODE_BUILTINS.has(root) || record.module.startsWith('node:');
      const key = `${file.language === 'python' ? 'python' : 'node'}:${root}`;
      const existing = libraries.get(key);
      if (existing) {
        existing.usedIn = [...new Set([...existing.usedIn, file.info.file])].sort();
      } else {
        libraries.set(key, {
          name: root,
          module: root,
          description: libraryDescription(root),
          builtIn,
          usedIn: [file.info.file]
        });
      }
    }
  }
  return [...libraries.values()].sort((a, b) => Number(a.builtIn) - Number(b.builtIn) || a.name.localeCompare(b.name));
}

export interface ResolvedGraph {
  callSites: CallSite[];
  edges: GraphEdge[];
  entryPoints: EntryPoint[];
}

/** Resolve all calls against one consistent snapshot of the parsed files. */
export function resolveGraph(files: ParsedFile[], aiResolutions: Map<string, string> = new Map()): ResolvedGraph {
  const context = makeContext(files);
  const functions = files.flatMap((file) => file.functions);
  const functionsById = new Map(functions.map((fn) => [fn.id, fn]));
  const callSites: CallSite[] = files.flatMap((file) => file.calls).map((call): CallSite => ({
    ...call,
    status: 'unknown',
    targetId: undefined,
    reason: undefined,
    aiGuessed: undefined
  }));
  const edges: GraphEdge[] = [];
  const edgeKeys = new Set<string>();

  for (const call of callSites) {
    const file = context.byFile.get(call.file);
    if (!file) {
      call.reason = 'The source file is no longer in the snapshot.';
      continue;
    }
    const sourceFunction = call.sourceFunctionId ? functionsById.get(call.sourceFunctionId) : undefined;
    const resolved = call.kind === 'jsx'
      ? resolveJsxCall(call.raw, file, sourceFunction, context)
      : resolveCall(call.raw, file, sourceFunction, context);
    let target = resolved.fn;
    let aiGuessed = false;
    if (!target) {
      const aiTargetId = aiResolutions.get(call.id);
      target = aiTargetId ? functionsById.get(aiTargetId) : undefined;
      aiGuessed = Boolean(target);
    }
    if (target) {
      call.status = 'resolved';
      call.targetId = target.id;
      call.reason = undefined;
      call.aiGuessed = aiGuessed || undefined;
      if (call.sourceFunctionId) {
        const kind = call.kind === 'jsx' ? 'render' : 'call';
        const key = `${call.sourceFunctionId}->${target.id}::${call.raw}::${kind}::${aiGuessed ? 'ai' : 'static'}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push({
            id: key,
            source: call.sourceFunctionId,
            target: target.id,
            label: call.raw,
            kind,
            confidence: call.possible ? 'possible' : 'confirmed',
            condition: call.condition,
            aiGuessed: aiGuessed || undefined,
            dashed: aiGuessed
          });
        }
      }
    } else {
      call.status = 'unknown';
      call.targetId = undefined;
      call.reason = resolved.reason || 'Unresolved call.';
      call.aiGuessed = undefined;
      if (call.sourceFunctionId) {
        const targetId = unknownId(call.raw);
        const key = `${call.sourceFunctionId}->${targetId}::${call.raw}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push({
          id: key,
          source: call.sourceFunctionId,
          target: targetId,
          label: `? ${call.raw}`,
          kind: call.kind === 'jsx' ? 'render' : 'call',
          confidence: 'possible',
          condition: call.condition,
          unknown: true,
          dashed: true
        });
        }
      }
    }
  }

  const entryPoints = makeEntries(functionsById, functions, callSites, files, edges);
  return { callSites, edges, entryPoints };
}

export function makeSnapshot(
  files: ParsedFile[],
  issues: import('./types').ScanIssue[],
  truncated: boolean,
  aiResolutions: Map<string, string> = new Map(),
  aiSuggestions: import('./types').AiSuggestion[] = []
): ProjectSnapshot {
  const context = makeContext(files);
  const resolved = resolveGraph(files, aiResolutions);
  const functions = files.flatMap((file) => file.functions).map(({ source: _source, contentHash: _hash, exportNames: _exportNames, ...fn }) => fn);
  const languageCounts: Record<string, number> = {};
  for (const file of files) {
    languageCounts[file.language] = (languageCounts[file.language] ?? 0) + 1;
  }
  const callCount = resolved.callSites.length;
  const resolvedCallCount = resolved.callSites.filter((call) => call.status === 'resolved').length;
  const libraries = collectLibraries(files, context);
  return {
    files: files.map((file) => ({ ...file.info })),
    functions,
    edges: resolved.edges,
    callSites: resolved.callSites,
    aiSuggestions: aiSuggestions.length > 0 ? aiSuggestions : undefined,
    dataFlow: inferDataFlow(files, resolved.callSites),
    entryPoints: resolved.entryPoints,
    libraries,
    summary: {
      fileCount: files.length,
      functionCount: functions.length,
      callCount,
      resolvedCallCount,
      unknownCallCount: callCount - resolvedCallCount,
      libraryCount: libraries.length,
      languageCounts,
      linesOfCode: files.reduce((total, file) => total + file.info.lineCount, 0)
    },
    issues,
    truncated,
    generatedAt: Date.now()
  };
}

export function relativeFileForAbsolute(files: ParsedFile[], absolutePath: string): string | undefined {
  const normalized = path.resolve(absolutePath);
  return files.find((file) => path.resolve(file.absolutePath) === normalized)?.info.file ?? toPosix(path.relative(process.cwd(), absolutePath));
}
