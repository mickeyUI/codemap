import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The headless sandbox keeps its GTK runtime in the user-local .libs directory.
// Prepend it only when present; normal developer machines use their system GTK.
const localLibraries = path.join(root, '.libs', 'usr', 'lib', 'x86_64-linux-gnu');
if (existsSync(localLibraries)) {
  process.env.LD_LIBRARY_PATH = [localLibraries, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
}

// The sandbox has no display by default. Re-enter once under Xvfb; the child
// sees DISPLAY and does not recurse.
if (!process.env.DISPLAY && process.platform === 'linux' && existsSync('/usr/bin/xvfb-run') && !process.env.CODEMAP_XVFB) {
  const result = spawnSync('/usr/bin/xvfb-run', ['-a', process.execPath, fileURLToPath(import.meta.url)], {
    stdio: 'inherit',
    env: { ...process.env, CODEMAP_XVFB: '1' }
  });
  process.exit(result.status ?? 1);
}

const fixtures = [
  ['python', path.join(root, 'test/fixtures/python')],
  ['typescript', path.join(root, 'test/fixtures/typescript')],
  ['react', path.join(root, 'test/fixtures/react')]
];
const extensionTestsPath = path.join(root, 'out/test/integration/extension.test.js');
if (!existsSync(extensionTestsPath)) {
  throw new Error('Integration bundle is missing. Run npm run build first.');
}

const selectedFixture = process.env.CODEMAP_FIXTURE_FILTER;
const builtinExtensions = path.join(root, '.vscode-test', 'empty-builtin-extensions');
await mkdir(builtinExtensions, { recursive: true });
for (const [name, fixture] of fixtures.filter(([name]) => !selectedFixture || name === selectedFixture)) {
  console.log(`\n=== CodeMap VS Code integration: ${name} ===`);
  // Each fixture gets a new profile so restored editors or settings from a
  // previous fixture can never affect this test's webview lifecycle.
  const profile = path.join(root, '.vscode-test', 'profiles', name);
  await rm(profile, { recursive: true, force: true });
  await runTests({
    version: process.env.CODEMAP_VSCODE_VERSION ?? '1.105.0',
    extensionDevelopmentPath: root,
    extensionTestsPath,
    launchArgs: [
      fixture,
      // Tree-sitter parses these fixtures directly; avoid the unrelated built-in
      // TypeScript language service during headless editor-open assertions.
      '--disable-extension=vscode.typescript-language-features',
      // Use an empty built-in extension directory in the constrained test
      // environment; the CodeMap development extension is loaded separately.
      `--builtin-extensions-dir=${builtinExtensions}`,
      '--disable-workspace-trust',
      '--skip-welcome',
      // The sandbox has about 2 GiB RAM and no GPU. Avoid keeping a software
      // GPU process and shared-memory buffers alive during host teardown.
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--user-data-dir=${profile}`
    ],
    extensionTestsEnv: {
      CODEMAP_FIXTURE: fixture,
      CODEMAP_FIXTURE_NAME: name
    }
  });
}
console.log('\nAll CodeMap VS Code fixtures passed.');
