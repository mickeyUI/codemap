# CodeMap

CodeMap is a local VS Code extension for exploring the call graph and control flow of a Python, JavaScript, TypeScript, JSX, or TSX repository. It parses source files with local Tree-sitter WASM grammars; it does not execute repository code.

## Quick start

### Install and use the extension

1. Download `CodeMap-0.1.0.vsix` from this workspace.
2. In VS Code, open **Extensions** (`Ctrl+Shift+X` / `Cmd+Shift+X`), open the **…** menu, and choose **Install from VSIX…**. Select `CodeMap-0.1.0.vsix`.
   - Alternatively, run `code --install-extension /path/to/CodeMap-0.1.0.vsix` in a terminal where the `code` command is available.
3. Open the folder containing your Python, JavaScript, TypeScript, JSX, or TSX source in VS Code 1.105 or newer.
4. Open the Command Palette and run **CodeMap: Open Repository Map**, or click the CodeMap status-bar item.
5. For React/JSX projects, the map opens on an expandable **component tree** with a marked root card: App renders Sidebar, ChatInput, and other components with labeled connections. Expand a branch to see what that component renders. Other projects open a focused **high-level flow**.
6. Enable **Data flow** only when you want the optional semantic view. Its relationship filter is also opt-in and can show props, returned JSX, callback emissions, or unresolved JSX. The component tree remains the default.
7. Use **Back to root** or collapse a branch in the component tree; flow views use breadcrumbs or **Overview** to go back. **High-level flow** shows a start, labelled branch lanes, join points, action/component cards, and an end. Use **Fullscreen** for a distraction-free canvas and **Open in editor** in the details to jump to a definition. **Rescan** after structural changes.

The extension works offline with AI disabled. Hooks and unresolved utility calls are hidden from the component tree; use **High-level flow** for the guided source outline or **Full call graph** for the complete graph. Unresolved JSX remains explicitly marked as uncertain in details and the optional data-flow view rather than being assigned a guessed target. Large full graphs start with file groups collapsed so you can expand only what you need. Optional AI setup is described below.

### Start coding on CodeMap itself

Open the `codemap` source folder in VS Code, then run:

```sh
npm install
npm run check
```

Use `npm run build` after source changes and `npm run package` to produce a new VSIX. The development commands and test runner are documented below.

## Features

- Component-structure map for React/JSX projects with direct render relationships, concise composition descriptions, breadcrumbs, search, entry-point selection, and a marked root card.
- Branch-aware high-level flow view with an explicit start/end, labelled `then`/`else` and loop lanes, join points, decision diamonds, color-coded action and component cards, directional connections, fullscreen mode, and bounded outlines for readability.
- Opt-in static data-flow view with relationship filters for props, returned JSX, callback emissions, and unresolved JSX; the component tree stays default.
- JSX attributes, expression values, boolean attributes, and spreads in render metadata and component details, plus props, state, hooks, children, returns, and emits.
- Separate technical call graph and explicit full-graph mode with collapsible file groups, bounded focused views, and visible unknown-call nodes.
- Function details, signatures, docstrings/comments, control-flow events, and editor jump/cursor synchronization.
- Static resolution of relative imports, Python modules, JavaScript/TypeScript imports, CommonJS exports/requires, tsconfig/jsconfig path aliases, common JSX component calls, and named/star/namespace re-exports.
- Conservative React wrapper handling for static `memo`/`forwardRef`/`lazy` patterns and namespace JSX; computed dynamic imports remain unknown.
- Explicit unknown-call and unknown-JSX states for unresolved or ambiguous relationships; CodeMap does not silently invent targets.
- Library inventory, repository statistics, and optional AI-assisted descriptions, summaries, and call suggestions with explicit accept/reject review and a clear-AI control.
- Incremental save/create/delete updates without rescanning the whole workspace.

## Use

1. Open a folder containing source files in VS Code 1.105 or newer.
2. Run **CodeMap: Open Repository Map** from the Command Palette, or click the CodeMap status-bar item.
3. For React projects, start with the component tree and expand branches to explore what each component renders. Use **Back to root** or collapse a branch to return, and **Open in editor** to jump to a definition.
4. Use **High-level flow** for a guided start-to-end outline with recognized branches, or **Full call graph** for the complete technical graph. Select a resolved call card to drill into its target, or use **Fullscreen** to expand the canvas. Use **Rescan** or **CodeMap: Rescan Repository** after structural changes.

Focused views are capped to stay responsive (24 overview functions, 24 direct callees, and 12 unknown calls per detail level). The component tree shows at most 24 children per branch and 80 visible nodes, expanding only when you ask. It hides hooks and external imports rather than displaying them as unknown cards. Unresolved JSX is counted and described as uncertain in details/data flow instead of receiving a fabricated target. The extension opens automatically for supported workspaces. The default scan budget is 500 files; change `codemap.maxFiles` if needed. Files larger than 1 MiB, dependency/build/cache directories, symlinks, secret-like paths, and ignored paths are skipped. Root and nested `.gitignore` files are supported, including nested negations; excluded parent directories and symbolic links remain skipped, and unreadable ignore files are reported.

## Optional AI

AI is **off by default**, and the graph, summaries, and source-docstring descriptions work without it. Run **CodeMap: Configure Optional AI** to choose:

- **Gemini** or **Groq**: a cloud provider. An API key is required and is stored in VS Code SecretStorage. CodeMap asks for explicit consent before the first cloud request; source excerpts, paths, and other supplied context are sent to that provider only after consent.
- **Ollama**: a local Ollama server (default `http://127.0.0.1:11434`). Install the selected model first, for example `ollama pull llama3.2`. No cloud request is made by the Ollama provider.

Model and server settings are available under `codemap.ai.*`. An AI target is only a pending suggestion until you choose **Accept**; **Reject** leaves the call unknown. Accepted relationships are dashed and labelled as reviewed AI, never as static facts, and **Clear AI** removes keys, consent, pending suggestions, and reviewed edges after confirmation. No real provider calls or credentials are included with this project.

## Development

```sh
npm install
npm run check       # typecheck, lint, unit tests, and build
npm run test:integration
npm run package     # builds CodeMap-0.1.0.vsix
```

The integration runner uses VS Code 1.105.0 and fresh profiles for the Python, TypeScript, and React fixtures. On a headless Linux machine it uses Xvfb when available and automatically prepends the workspace-local `.libs` GTK path when that sandbox runtime is present. The checked-in runner uses an empty built-in-extension directory and disables GPU/shared-memory features to keep the test host below the sandbox memory limit; this avoids unrelated built-in language services and background extensions without disabling CodeMap.

To run one fixture:

```sh
CODEMAP_FIXTURE_FILTER=typescript npm run test:integration
```

The parser assets are pinned to `web-tree-sitter` 0.20.8 and the local grammar WASM files in `parser-wasm/`. See `DECISIONS.md` for compatibility, scanning, graph, AI, and test-environment decisions.

## Scope and limitations

CodeMap is a read-only explorer, not a refactoring or editing tool. The high-level flow expands statically recognized `if`/`else`, loop, and `try` bodies into branch lanes, but it is not a complete control-flow graph; unsupported paths remain in the editor rather than being guessed. Dynamic dispatch, receiver types, computed dynamic imports, and some import forms can remain unknown. It does not promise complete Git ignore semantics, execute tests, or provide a minimap/export workflow. Full design notes and current verification limits are recorded in `DECISIONS.md`.
