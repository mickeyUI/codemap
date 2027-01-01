import { build } from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fromRoot = (...parts) => path.join(root, ...parts);

await rm(fromRoot('out'), { recursive: true, force: true });
await mkdir(fromRoot('out'), { recursive: true });
await mkdir(fromRoot('media'), { recursive: true });
await mkdir(fromRoot('parser-wasm'), { recursive: true });

// Ship the exact parser runtime and grammar binaries used by the extension.
const wasmFiles = [
  ['web-tree-sitter/tree-sitter.wasm', 'tree-sitter.wasm'],
  ['tree-sitter-wasms/out/tree-sitter-python.wasm', 'tree-sitter-python.wasm'],
  ['tree-sitter-wasms/out/tree-sitter-javascript.wasm', 'tree-sitter-javascript.wasm'],
  ['tree-sitter-wasms/out/tree-sitter-typescript.wasm', 'tree-sitter-typescript.wasm'],
  ['tree-sitter-wasms/out/tree-sitter-tsx.wasm', 'tree-sitter-tsx.wasm']
];
for (const [source, destination] of wasmFiles) {
  await copyFile(fromRoot('node_modules', source), fromRoot('parser-wasm', destination));
}

await build({
  entryPoints: [fromRoot('src/extension.ts')],
  outfile: fromRoot('out/extension.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['vscode'],
  sourcemap: true,
  logLevel: 'info'
});

await build({
  entryPoints: [fromRoot('webview/main.tsx')],
  outfile: fromRoot('media/codemap.js'),
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  minify: true,
  sourcemap: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info'
});

const integrationEntry = fromRoot('test/integration/extension.test.ts');
if (existsSync(integrationEntry)) {
  await build({
    entryPoints: [integrationEntry],
    outfile: fromRoot('out/test/integration/extension.test.js'),
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['vscode'],
    sourcemap: true,
    logLevel: 'info'
  });
}

console.log('CodeMap build complete: extension, webview, and local WASM grammars.');
