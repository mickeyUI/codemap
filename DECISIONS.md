# CodeMap decisions

- **Parser binding:** `web-tree-sitter` is pinned to 0.20.8 because the free
  `tree-sitter-wasms` 0.1.13 grammar binaries use its ABI. Newer bindings reject
  those grammars during a real load test. The four required grammar WASM files
  are shipped locally; no parser service or AI key is needed.
- **Tool versions:** `@vscode/test-electron` 2.5.2 and `@vscode/vsce` 3.9.2 are
  used because the newest releases require Node versions newer than the build
  environment. This does not change extension runtime behavior.
- **Scan budget:** at most 500 supported source files are parsed by default.
  The setting `codemap.maxFiles` can raise that budget. Dependency, virtualenv,
  build, cache, symlink, secret-like, and files over 1 MiB are skipped.
  Save/create/delete events use the same ignore and budget rules without a
  second directory walk; a newly ignored tracked file is removed from the map.
- **Parser reuse:** immutable grammar `Language` objects are cached by resolved
  WASM directory and grammar, with failed loads evicted. Each file still gets a
  fresh `Parser` and syntax tree, so language state cannot leak between files.
- **Ignore behavior:** the workspace root `.gitignore` is honored, and nested
  `.gitignore` files are applied in root-to-leaf order so nested negations can
  re-include files. An excluded parent directory is still not traversed. Symbolic
  links are skipped during scans and rejected during incremental updates;
  unreadable or invalid ignore files produce scan issues without stopping discovery.
  Git's complete edge-case semantics are not promised.
- **Functions:** named functions, methods, and functions/arrow functions assigned
  to a name are indexed. Unrelated anonymous callbacks are not given invented
  names; explicit CommonJS export names and static React wrapper variables are
  the narrow exceptions. JSX components are included when a function returns JSX.
- **Unknown calls and JSX:** unresolved or ambiguous calls remain visible as
  explicitly labelled unknown nodes with dashed edges. Unresolved JSX is counted
  and described as uncertain in details/data flow rather than receiving a
  fabricated target. CodeMap never silently invents a target. Optional AI
  resolution is pending until accepted, then dashed and separately labelled as
  reviewed AI; rejected suggestions leave the call unknown.
- **Entry points:** conventional names, Python main guards, top-level calls, and
  entry-like filenames provide heuristic suggestions. The dropdown can select
  any indexed function; suggestions are labelled as heuristics.
- **AI defaults:** Gemini `gemini-3.8-flash`, Groq `openai/gpt-oss-20b`, and
  Ollama `llama3.2` were checked against current provider documentation on
  2026-12-30. All are configurable. Cloud providers require explicit consent;
  Ollama is local-only. Keys live in VS Code SecretStorage. Documentation
  establishes model/API existence, not a free tier or a live integration test;
  no credentials or real provider calls were used.
- **Graph presentation:** React/JSX projects open a bounded component-structure
  view by default. Direct JSX render boundaries become labeled `renders` edges;
  hooks, ordinary utility calls, external imports, and unresolved JSX elements
  are hidden instead of becoming a wall of unknown cards. An expandable component
  tree nests direct rendered components under their parent, with `renders`
  connection labels and a concise composition summary; branches expand only on
  request (24 children per branch, 80 visible nodes). The root card is marked
  visually so the starting point is clear. **High-level flow** provides a
  bounded outline with explicit start/end nodes, decision diamonds, labelled
  branch lanes, join points, action/component cards, directional connectors,
  a legend, and a fullscreen canvas. Structured parser metadata expands
  recognized `if`/`else`, loop, and `try` bodies; it is not a complete CFG, and
  unsupported paths remain in the editor rather than being guessed. Calls in
  conditions and return expressions are placed before their control step, and
  early returns do not receive a false continuation edge. Resolved call cards
  can drill into their targets; unresolved calls remain unknown and accepted AI
  relationships stay dashed and labelled. **Full call graph** remains explicit and uses file-group parent
  cards in a top-to-bottom ELK layout. Large full graphs (over 40 functions)
  start with file groups collapsed. Focused limits are 24 overview functions,
  24 direct callees/components, and 12 unknown calls per detail level.
  Unique-name fallback is limited to local barrel lookup misses; external,
  missing, ambiguous, and explicitly unexported imports are not guessed. Export
  lists and `export default Name` are indexed statically. Search and React Flow
  zoom controls are provided; no minimap, export, editing, or refactoring
  features are included.
- **JSX semantics and data flow:** render nodes retain literal/expression,
  boolean, and spread attributes. Component details derive props (including
  optional/default/rest props), state, hooks, direct children, returns, and
  simple callback emits offline. Optional data-flow edges are derived only from
  statically resolved, non-AI JSX: props flow parent to child, while returned
  JSX and possible emissions flow child to parent. Data flow and its relationship
  filter are off by default; the expandable component tree remains the default
  UI. AI-reviewed JSX never becomes a static data-flow edge.
- **Re-exports:** named aliases, default aliases, `export *`, and namespace
  re-exports are recorded during parsing and traversed during resolution.
  Circular, missing, or ambiguous branches remain uncertain instead of selecting
  an arbitrary definition.
- **Module resolution:** CommonJS literal requires, destructured/member imports,
  `module.exports`/`exports.name` assignments, and static CommonJS re-exports are
  indexed without evaluating code. Nearest `tsconfig.json`/`jsconfig.json`
  `compilerOptions.paths` mappings support exact and single-wildcard patterns,
  JSONC, `baseUrl`, and relative `extends`; inherited targets stay relative to
  their defining config. JavaScript resolution never selects Python files with
  the same basename. Computed requires/imports and unresolved aliases remain
  unknown rather than falling back to a guessed library or definition.
- **React wrappers:** static `memo`/`forwardRef` expressions can alias an explicit
  local/imported component, and `forwardRef`/`memo` render callbacks may use the
  wrapper variable's explicit name. `lazy(() => import('literal'))` resolves the
  module default export. Computed lazy imports and other wrapper expressions are
  not aliased. Namespace JSX continues through the normal static import resolver.
- **P2 scope:** React render trees and a basic/AI project summary are included
  as the requested second-priority features. AI summaries are opt-in and the
  basic statistics remain available offline.
- **Headless integration host:** the sandbox has about 2 GiB RAM. Earlier
  TypeScript/React extension hosts were OOM-killed with code 9. The runner now
  uses an empty `--builtin-extensions-dir`, disables GPU and shared-memory
  features, and retains CodeMap as the development extension. The full Python,
  TypeScript, and React suite then passed with host exit code 0 on 2026-12-30.
  This is a test-environment constraint, not a change to extension runtime
  behavior.
