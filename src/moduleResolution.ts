import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { DiscoveredFile, ModulePathAlias } from './types';

interface TsConfig {
  extends?: string;
  compilerOptions?: {
    baseUrl?: string;
    paths?: Record<string, string[]>;
  };
}

interface ResolvedTsConfig {
  baseUrl: string;
  /** Absolute targets, preserving the directory of the config that defined them. */
  paths: Record<string, string[]>;
}

const CONFIG_NAMES = ['tsconfig.json', 'jsconfig.json'] as const;

const nearestConfigCache = new Map<string, string | null>();
const configAliasesCache = new Map<string, ModulePathAlias[]>();

/** Clear cached tsconfig/jsconfig lookups (called at the start of a fresh scan). */
export function clearModulePathAliasCache(): void {
  nearestConfigCache.clear();
  configAliasesCache.clear();
}

/** Strip JSONC comments without touching comment-like text inside strings. */
function stripComments(text: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
    } else if (char === '/' && next === '/') {
      index += 2;
      while (index < text.length && text[index] !== '\n') index += 1;
      result += '\n';
    } else if (char === '/' && next === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 1;
      result += ' ';
    } else {
      result += char;
    }
  }
  return result;
}

/** Remove trailing commas while preserving commas inside string literals. */
function stripTrailingCommas(text: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      continue;
    }
    if (char === ',') {
      let lookahead = index + 1;
      while (lookahead < text.length && /\s/.test(text[lookahead])) lookahead += 1;
      if (text[lookahead] === '}' || text[lookahead] === ']') continue;
    }
    result += char;
  }
  return result;
}

function parseJsonc(text: string): TsConfig {
  return JSON.parse(stripTrailingCommas(stripComments(text))) as TsConfig;
}

async function readConfig(configPath: string, seen = new Set<string>()): Promise<ResolvedTsConfig | undefined> {
  const normalized = path.resolve(configPath);
  if (seen.has(normalized)) return undefined;
  seen.add(normalized);
  let text: string;
  try {
    text = await fs.readFile(normalized, 'utf8');
  } catch {
    return undefined;
  }
  let config: TsConfig;
  try {
    config = parseJsonc(text);
  } catch {
    // A malformed optional config must not prevent offline source analysis.
    return undefined;
  }

  const configDirectory = path.dirname(normalized);
  let inherited: ResolvedTsConfig | undefined;
  if (config.extends && (config.extends.startsWith('.') || path.isAbsolute(config.extends))) {
    const requested = path.resolve(configDirectory, config.extends);
    const candidates = path.extname(requested) ? [requested] : [`${requested}.json`, path.join(requested, 'tsconfig.json')];
    for (const candidate of candidates) {
      inherited = await readConfig(candidate, seen);
      if (inherited) break;
    }
  }
  const configuredBase = config.compilerOptions?.baseUrl;
  const baseUrl = typeof configuredBase === 'string'
    ? path.resolve(configDirectory, configuredBase)
    : inherited?.baseUrl ?? configDirectory;
  let paths = inherited?.paths ?? {};
  const ownPaths = config.compilerOptions?.paths;
  if (ownPaths && typeof ownPaths === 'object') {
    paths = {};
    for (const [pattern, targets] of Object.entries(ownPaths)) {
      if (!Array.isArray(targets)) continue;
      const absoluteTargets = targets
        .filter((target): target is string => typeof target === 'string')
        .map((target) => path.resolve(baseUrl, target));
      if (absoluteTargets.length > 0) paths[pattern] = absoluteTargets;
    }
  }
  return { baseUrl, paths };
}

async function findConfig(file: DiscoveredFile): Promise<string | undefined> {
  const root = path.resolve(file.root);
  let directory = path.dirname(path.resolve(file.absolutePath));
  if (directory !== root && !directory.startsWith(`${root}${path.sep}`)) return undefined;
  const visited: string[] = [];
  while (true) {
    const cacheKey = `${root}\0${directory}`;
    if (nearestConfigCache.has(cacheKey)) {
      const cached = nearestConfigCache.get(cacheKey) ?? undefined;
      for (const key of visited) nearestConfigCache.set(key, cached ?? null);
      return cached;
    }
    visited.push(cacheKey);
    for (const name of CONFIG_NAMES) {
      const candidate = path.join(directory, name);
      try {
        const stat = await fs.stat(candidate);
        if (stat.isFile()) {
          for (const key of visited) nearestConfigCache.set(key, candidate);
          return candidate;
        }
      } catch {
        // Try the next config name or parent directory.
      }
    }
    if (directory === root) {
      for (const key of visited) nearestConfigCache.set(key, null);
      return undefined;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      for (const key of visited) nearestConfigCache.set(key, null);
      return undefined;
    }
    directory = parent;
  }
}

/** Match an exact path or one single-wildcard TypeScript paths pattern. */
export function matchModulePathAlias(alias: ModulePathAlias, module: string): string | undefined {
  const star = alias.pattern.indexOf('*');
  if (star < 0) return module === alias.pattern ? '' : undefined;
  if (alias.pattern.indexOf('*', star + 1) >= 0) return undefined;
  const prefix = alias.pattern.slice(0, star);
  const suffix = alias.pattern.slice(star + 1);
  if (!module.startsWith(prefix) || !module.endsWith(suffix)) return undefined;
  if (module.length < prefix.length + suffix.length) return undefined;
  return module.slice(prefix.length, module.length - suffix.length);
}

export function findMatchingPathAlias(aliases: readonly ModulePathAlias[] | undefined, module: string): ModulePathAlias | undefined {
  return aliases?.find((alias) => matchModulePathAlias(alias, module) !== undefined);
}

/** Load static path mappings nearest to a JavaScript/TypeScript source file. */
export async function loadModulePathAliases(file: DiscoveredFile): Promise<ModulePathAlias[]> {
  if (file.language === 'python') return [];
  const configPath = await findConfig(file);
  if (!configPath) return [];
  const normalized = path.resolve(configPath);
  const cached = configAliasesCache.get(normalized);
  if (cached) return cached;
  const config = await readConfig(normalized);
  if (!config) {
    configAliasesCache.set(normalized, []);
    return [];
  }
  const result: ModulePathAlias[] = [];
  for (const [pattern, targets] of Object.entries(config.paths)) {
    if (targets.length > 0) result.push({ pattern, targets });
  }
  configAliasesCache.set(normalized, result);
  return result;
}
