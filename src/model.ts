import { promises as fs } from 'node:fs';
import path from 'node:path';
import { scanWorkspace, isSupportedSourcePath, isPathIgnored, languageForFile, MAX_FILE_BYTES, toPosix } from './scanner';
import { ParserEngine } from './parser/engine';
import { parseFile } from './parser/parseFile';
import { makeSnapshot } from './graph';
import { clearModulePathAliasCache } from './moduleResolution';
import type { AiSuggestion, DiscoveredFile, FunctionNode, ProjectSnapshot, ScanIssue } from './types';

const yieldToEditor = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * The model owns parsed data, not VS Code objects. This keeps parser and graph
 * tests independent of an extension host and makes incremental updates easy to
 * verify by counting parses per file.
 */
export class RepositoryModel {
  private readonly files = new Map<string, import('./types').ParsedFile>();
  private readonly parseCounts = new Map<string, number>();
  private readonly aiResolutions = new Map<string, string>();
  private readonly aiSuggestions = new Map<string, AiSuggestion>();
  private readonly functionsById = new Map<string, FunctionNode>();
  private cachedSnapshot: ProjectSnapshot | undefined;
  private roots: string[] = [];
  private issues: ScanIssue[] = [];
  private truncated = false;

  constructor(private readonly engine: ParserEngine, private readonly maxFiles = 500) {}

  async scan(
    roots: string[],
    onProgress?: (current: number, total: number, file: string) => void
  ): Promise<ProjectSnapshot> {
    this.roots = roots.map((root) => path.resolve(root));
    this.files.clear();
    this.parseCounts.clear();
    this.aiResolutions.clear();
    this.aiSuggestions.clear();
    this.functionsById.clear();
    this.cachedSnapshot = undefined;
    this.issues = [];
    this.truncated = false;
    clearModulePathAliasCache();
    const discovered = await scanWorkspace(this.roots, { maxFiles: this.maxFiles });
    this.issues.push(...discovered.issues);
    this.truncated = discovered.truncated;
    let current = 0;
    for (const file of discovered.files) {
      current += 1;
      onProgress?.(current, discovered.files.length, file.relativePath);
      try {
        const source = await fs.readFile(file.absolutePath, 'utf8');
        const parsed = await parseFile(this.engine, this.displayFile(file, roots.length), source);
        const resolvedPath = path.resolve(file.absolutePath);
        this.setParsedFile(resolvedPath, parsed);
        this.parseCounts.set(resolvedPath, 1);
      } catch (error) {
        this.issues.push({ path: file.relativePath, reason: `Parse failed: ${(error as Error).message}` });
      }
      // Parsing is synchronous inside WASM. Yielding between small files keeps
      // cursor and save events responsive on a few-hundred-file repository.
      if (current % 8 === 0) {
        await yieldToEditor();
      }
    }
    return this.snapshot();
  }

  private setParsedFile(normalized: string, parsed: import('./types').ParsedFile): void {
    const previous = this.files.get(normalized);
    if (previous) {
      for (const fn of previous.functions) {
        this.functionsById.delete(fn.id);
      }
    }
    this.files.set(normalized, parsed);
    for (const fn of parsed.functions) {
      this.functionsById.set(fn.id, fn);
    }
    this.cachedSnapshot = undefined;
  }

  private deleteParsedFile(normalized: string): void {
    const previous = this.files.get(normalized);
    if (!previous) return;
    for (const fn of previous.functions) {
      this.functionsById.delete(fn.id);
    }
    this.files.delete(normalized);
    this.cachedSnapshot = undefined;
  }

  private invalidateSnapshot(): void {
    this.cachedSnapshot = undefined;
  }

  private displayFile(file: DiscoveredFile, rootCount: number): DiscoveredFile {
    if (rootCount <= 1) {
      return file;
    }
    return { ...file, relativePath: toPosix(path.join(path.basename(file.root), file.relativePath)) };
  }

  private rootFor(absolutePath: string): string | undefined {
    const normalized = path.resolve(absolutePath);
    return this.roots.find((root) => normalized === root || normalized.startsWith(`${root}${path.sep}`));
  }

  /** Re-parse exactly one saved file; no directory walk or other parse occurs. */
  async updateFile(absolutePath: string): Promise<boolean> {
    const normalized = path.resolve(absolutePath);
    const root = this.rootFor(normalized);
    if (!root || !isSupportedSourcePath(normalized)) {
      return false;
    }
    const tracked = this.files.has(normalized);
    if (await isPathIgnored(normalized, this.roots)) {
      if (tracked) {
        this.deleteParsedFile(normalized);
        return true;
      }
      return false;
    }
    if (!tracked && this.files.size >= this.maxFiles) {
      return false;
    }
    const language = languageForFile(normalized)!;
    const rootCount = this.roots.length;
    const relativePath = this.displayFile({
      absolutePath: normalized,
      relativePath: toPosix(path.relative(root, normalized)),
      root,
      language
    }, rootCount).relativePath;
    try {
      const stat = await fs.stat(normalized);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
        if (tracked) {
          this.deleteParsedFile(normalized);
          return true;
        }
        return false;
      }
      const source = await fs.readFile(normalized, 'utf8');
      const discovered: DiscoveredFile = {
        absolutePath: normalized,
        relativePath,
        root,
        language
      };
      const parsed = await parseFile(this.engine, discovered, source);
      this.setParsedFile(normalized, parsed);
      this.parseCounts.set(normalized, (this.parseCounts.get(normalized) ?? 0) + 1);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.deleteParsedFile(normalized);
        return true;
      }
      this.issues.push({ path: relativePath, reason: `Parse failed: ${(error as Error).message}` });
      this.invalidateSnapshot();
      return true;
    }
  }

  removeFile(absolutePath: string): void {
    this.deleteParsedFile(path.resolve(absolutePath));
  }

  snapshot(): ProjectSnapshot {
    if (this.cachedSnapshot) {
      return this.cachedSnapshot;
    }
    const files = [...this.files.values()];
    const base = makeSnapshot(files, this.issues, this.truncated, this.aiResolutions);
    if (this.aiSuggestions.size === 0) {
      this.cachedSnapshot = base;
      return base;
    }
    const unknownCalls = new Set(base.callSites.filter((call) => call.status === 'unknown').map((call) => call.id));
    const functions = new Set(base.functions.map((fn) => fn.id));
    const suggestions: AiSuggestion[] = [];
    for (const [callId, suggestion] of this.aiSuggestions) {
      if (unknownCalls.has(suggestion.callId) && functions.has(suggestion.targetId)) {
        suggestions.push(suggestion);
      } else {
        this.aiSuggestions.delete(callId);
      }
    }
    // Attach surviving suggestions directly without re-running makeSnapshot().
    const result: ProjectSnapshot = suggestions.length > 0
      ? { ...base, aiSuggestions: suggestions }
      : base;
    this.cachedSnapshot = result;
    return result;
  }

  getFunction(id: string): FunctionNode | undefined {
    return this.functionsById.get(id);
  }

  getParseCount(absolutePath: string): number {
    return this.parseCounts.get(path.resolve(absolutePath)) ?? 0;
  }

  getParseCounts(): ReadonlyMap<string, number> {
    return this.parseCounts;
  }

  stageAiResolution(callId: string, targetId: string, reason: string): AiSuggestion | undefined {
    const target = this.getFunction(targetId);
    const call = this.snapshot().callSites.find((candidate) => candidate.id === callId && candidate.status === 'unknown');
    if (!target || !call) return undefined;
    const suggestion: AiSuggestion = {
      callId,
      targetId,
      targetName: target.qualifiedName,
      targetFile: target.file,
      reason
    };
    this.aiSuggestions.set(callId, suggestion);
    this.invalidateSnapshot();
    return suggestion;
  }

  /** Accepting is the only operation that applies an AI suggestion to the graph. */
  reviewAiSuggestion(callId: string, accepted: boolean): boolean {
    const suggestion = this.aiSuggestions.get(callId);
    if (!suggestion) return false;
    if (accepted && !this.applyAiResolution(callId, suggestion.targetId)) return false;
    this.aiSuggestions.delete(callId);
    this.invalidateSnapshot();
    return true;
  }

  clearAiResolutions(): void {
    this.aiResolutions.clear();
    this.aiSuggestions.clear();
    this.invalidateSnapshot();
  }

  applyAiResolution(callId: string, targetId: string): boolean {
    if (!this.getFunction(targetId)) {
      return false;
    }
    const call = this.snapshot().callSites.find((candidate) => candidate.id === callId);
    if (!call || call.status === 'resolved') {
      return false;
    }
    this.aiResolutions.set(callId, targetId);
    this.invalidateSnapshot();
    return true;
  }
}
