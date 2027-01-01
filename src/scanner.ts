import { promises as fs } from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import type { DiscoveredFile, ScanIssue, ScanResult, SourceLanguage } from './types';

const SUPPORTED_EXTENSIONS: Record<string, SourceLanguage> = {
  '.py': 'python',
  '.js': 'javascript',
  '.jsx': 'jsx',
  '.ts': 'typescript',
  '.tsx': 'tsx'
};

// Dependencies, virtual environments, and generated output are not source.
const SKIPPED_DIRECTORIES = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'bower_components', 'vendor',
  'venv', '.venv', 'env', '.env', '__pycache__', '.pytest_cache', '.mypy_cache',
  'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.output', 'target',
  '.turbo', '.parcel-cache', '.cache', '.arena'
]);

const SECRET_FILE = /(^|\/)(id_rsa|id_ed25519|credentials?|secrets?)(?:\.|$)/i;
export const MAX_FILE_BYTES = 1024 * 1024;

export function languageForFile(filePath: string): SourceLanguage | undefined {
  return SUPPORTED_EXTENSIONS[path.extname(filePath).toLowerCase()];
}

export function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function isSecretLike(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  const base = path.posix.basename(normalized);
  return base.startsWith('.env') || SECRET_FILE.test(normalized) || /^(id_rsa|id_ed25519|credentials?|secrets?)(\..+)?$/i.test(base);
}

interface IgnoreContext {
  matcher: Ignore;
  base: string;
}

function relativeTo(context: IgnoreContext, absolutePath: string, directory = false): string {
  const relative = toPosix(path.relative(context.base, absolutePath));
  return directory ? `${relative}/` : relative;
}

function isSkippedRelativePath(relativePath: string): boolean {
  const segments = toPosix(relativePath).split('/').filter(Boolean);
  return segments.some((segment) => SKIPPED_DIRECTORIES.has(segment)) || isSecretLike(relativePath);
}

type IgnoreDecision = 'ignored' | 'unignored' | undefined;

function decisionFor(context: IgnoreContext, absolutePath: string, directory: boolean): IgnoreDecision {
  try {
    const result = context.matcher.checkIgnore(relativeTo(context, absolutePath, directory));
    if (result.unignored) return 'unignored';
    if (result.ignored) return 'ignored';
  } catch {
    // A path outside a matcher's base is not a usable ignore decision.
  }
  return undefined;
}

/** Apply root rules first and deeper .gitignore rules in repository order. */
function isIgnored(contexts: readonly IgnoreContext[], absolutePath: string, directory = false): boolean {
  let ignored = false;
  for (const context of contexts) {
    const decision = decisionFor(context, absolutePath, directory);
    if (decision === 'ignored') ignored = true;
    else if (decision === 'unignored') ignored = false;
  }
  return ignored;
}

/** Reject final files and every parent component that is a symbolic link. */
async function hasSymbolicLink(root: string, normalized: string): Promise<boolean> {
  const relative = path.relative(root, normalized);
  if (relative.startsWith(`..${path.sep}`) || relative === '..') return true;
  let current = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      return true;
    }
  }
  return false;
}

/**
 * Check one candidate without walking the workspace. This is used by save and
 * create events so incremental updates obey the same ignore and skip rules as
 * the initial scan.
 */
export async function isPathIgnored(absolutePath: string, roots: string[]): Promise<boolean> {
  const normalized = path.resolve(absolutePath);
  const root = roots.map((candidate) => path.resolve(candidate))
    .find((candidate) => normalized === candidate || normalized.startsWith(`${candidate}${path.sep}`));
  if (!root) return true;
  const relative = toPosix(path.relative(root, normalized));
  if (isSkippedRelativePath(relative)) return true;
  if (await hasSymbolicLink(root, normalized)) return true;

  const contexts: IgnoreContext[] = [];
  const rootMatcher = await loadMatcher(path.join(root, '.gitignore'));
  if (rootMatcher) contexts.push({ matcher: rootMatcher, base: root });
  const segments = relative.split('/').filter(Boolean);
  let current = root;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const directory = path.join(current, segments[index]);
    if (isIgnored(contexts, directory, true)) return true;
    const nested = await loadMatcher(path.join(directory, '.gitignore'));
    if (nested) contexts.push({ matcher: nested, base: directory });
    current = directory;
  }
  return isIgnored(contexts, normalized);
}

/**
 * Discover files without evaluating repository code. Each nested ignore file
 * gets its own base directory, so its patterns are relative to that directory.
 */
export async function scanWorkspace(
  roots: string[],
  options: { maxFiles?: number; onIssue?: (issue: ScanIssue) => void } = {}
): Promise<ScanResult> {
  const maxFiles = options.maxFiles ?? 500;
  const files: DiscoveredFile[] = [];
  const issues: ScanIssue[] = [];
  let truncated = false;

  const report = (issue: ScanIssue) => {
    issues.push(issue);
    options.onIssue?.(issue);
  };

  for (const root of roots) {
    const rootMatcher = await loadMatcher(path.join(root, '.gitignore'), report);
    const contexts: IgnoreContext[] = rootMatcher ? [{ matcher: rootMatcher, base: root }] : [];
    await walk(root, root, contexts);
  }

  async function walk(directory: string, root: string, contexts: IgnoreContext[]): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      report({ path: directory, reason: `Cannot read directory: ${(error as Error).message}` });
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      const absolutePath = path.join(directory, entry.name);
      const relativePath = toPosix(path.relative(root, absolutePath));
      if (entry.isSymbolicLink()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name) && !isSecretLike(relativePath)) {
          report({ path: relativePath, reason: 'Skipped a symbolic link.' });
        }
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name) || isSecretLike(relativePath)) {
          continue;
        }
        if (isIgnored(contexts, absolutePath, true)) continue;
        const nested = await loadMatcher(path.join(absolutePath, '.gitignore'), report);
        const nextContexts = nested ? [...contexts, { matcher: nested, base: absolutePath }] : contexts;
        await walk(absolutePath, root, nextContexts);
      } else if (entry.isFile()) {
        if (isSecretLike(relativePath)) {
          report({ path: relativePath, reason: 'Skipped a secret-like file.' });
          continue;
        }
        const language = languageForFile(absolutePath);
        if (!language || absolutePath.endsWith('.d.ts')) {
          continue;
        }
        if (isIgnored(contexts, absolutePath)) continue;
        try {
          const stat = await fs.stat(absolutePath);
          if (stat.size > MAX_FILE_BYTES) {
            report({ path: relativePath, reason: 'Skipped a file larger than 1 MiB.' });
            continue;
          }
          files.push({ absolutePath, relativePath, root, language });
        } catch (error) {
          report({ path: relativePath, reason: (error as Error).message });
        }
      }
    }
  }

  return { files, issues, truncated };
}

async function loadMatcher(filePath: string, onIssue?: (issue: ScanIssue) => void): Promise<Ignore | undefined> {
  let contents: string;
  try {
    contents = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      onIssue?.({ path: filePath, reason: `Cannot read ignore file: ${(error as Error).message}` });
    }
    return undefined;
  }
  try {
    return ignore().add(contents);
  } catch (error) {
    onIssue?.({ path: filePath, reason: `Cannot parse ignore file: ${(error as Error).message}` });
    return undefined;
  }
}

export function isSupportedSourcePath(filePath: string): boolean {
  return Boolean(languageForFile(filePath)) && !filePath.endsWith('.d.ts') && !isSecretLike(filePath);
}
