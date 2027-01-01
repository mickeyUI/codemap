/** A source language understood by the static parser. */
export type SourceLanguage = 'python' | 'javascript' | 'typescript' | 'jsx' | 'tsx';

export interface DiscoveredFile {
  absolutePath: string;
  /** POSIX-style path relative to its workspace root. */
  relativePath: string;
  root: string;
  language: SourceLanguage;
}

export interface ScanIssue {
  path: string;
  reason: string;
}

export interface ScanResult {
  files: DiscoveredFile[];
  issues: ScanIssue[];
  truncated: boolean;
}

export interface ControlFlowEvent {
  id: string;
  type: 'start' | 'condition' | 'loop' | 'try' | 'catch' | 'return' | 'early-return' | 'async' | 'await' | 'end';
  label: string;
  line: number;
  column: number;
}

/** A statically recognized branch body in the optional structured flow outline. */
export interface ControlFlowBranch {
  id: string;
  kind: 'then' | 'else' | 'body' | 'exit' | 'try' | 'catch' | 'finally';
  label: string;
  startLine: number;
  endLine: number;
  steps: ControlFlowStep[];
}

/** A source step with optional statically recognized branch bodies. */
export interface ControlFlowStep {
  id: string;
  type: ControlFlowEvent['type'];
  label: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  branches?: ControlFlowBranch[];
}

export type RelationshipConfidence = 'confirmed' | 'possible';

export interface RenderAttribute {
  name: string;
  /** Normalized source expression, or true for a boolean attribute. */
  value: string;
  line: number;
  kind: 'value' | 'boolean' | 'spread';
}

export interface RenderNode {
  tag: string;
  line: number;
  column?: number;
  attributes?: RenderAttribute[];
  /** True when a conditional/logical branch may not render this node. */
  possible?: boolean;
  condition?: string;
  children: RenderNode[];
}

export interface ComponentProp {
  name: string;
  type?: string;
  required: boolean;
  defaultValue?: string;
  line: number;
  kind: 'parameter' | 'destructured' | 'rest';
}

export interface ComponentState {
  name: string;
  setter?: string;
  initialValue?: string;
  line: number;
}

export interface ComponentHook {
  name: string;
  line: number;
}

export interface ComponentChild {
  tag: string;
  line: number;
  component: boolean;
  possible: boolean;
  condition?: string;
}

export interface ComponentReturn {
  line: number;
  expression: string;
  possible: boolean;
}

export interface ComponentEmit {
  name: string;
  handler: string;
  targetTag: string;
  line: number;
}

/** Offline facts derived from syntax; no AI-generated semantics are stored here. */
export interface ComponentSemantics {
  purpose: string;
  purposeSource: 'documentation' | 'static-inference';
  props: ComponentProp[];
  state: ComponentState[];
  hooks: ComponentHook[];
  children: ComponentChild[];
  returns: ComponentReturn[];
  emits: ComponentEmit[];
}

export interface FunctionNode {
  id: string;
  file: string;
  absolutePath: string;
  root: string;
  language: SourceLanguage;
  name: string;
  qualifiedName: string;
  kind: 'function' | 'method' | 'component';
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  signature: string;
  description: string;
  descriptionSource: 'docstring' | 'comment' | 'signature' | 'none';
  isAsync: boolean;
  isExported: boolean;
  isDefaultExport: boolean;
  /** Exported names, including aliases from export lists. */
  exportNames?: string[];
  isComponent: boolean;
  component?: ComponentSemantics;
  /** Kept in the extension host only; it is never sent to the webview. */
  source: string;
  contentHash: string;
  controlFlow: ControlFlowEvent[];
  /** Structured branch bodies used by the branch-aware high-level visual. */
  flowTree?: ControlFlowStep[];
  renderTree?: RenderNode;
}

export type PublicFunction = Omit<FunctionNode, 'source' | 'contentHash' | 'exportNames'>;

export interface ModulePathAlias {
  /** Exact specifier or a single-wildcard pattern such as `@/*`. */
  pattern: string;
  /** Absolute targets, in TypeScript configuration order. */
  targets: string[];
}

/** A statically recognizable React wrapper alias; never an AI suggestion. */
export interface JsxAliasRecord {
  file: string;
  absolutePath: string;
  root: string;
  localName: string;
  wrapper: 'memo' | 'forwardRef' | 'lazy';
  /** Local/imported expression for memo and forwardRef aliases. */
  targetName?: string;
  /** Literal module specifier for lazy aliases. */
  module?: string;
  importedName?: string;
  isRelative: boolean;
}

export interface ImportRecord {
  file: string;
  absolutePath: string;
  root: string;
  module: string;
  importedName?: string;
  alias?: string;
  localName: string;
  kind: 'import' | 'require';
  importKind: 'default' | 'named' | 'namespace' | 'module' | 'require';
  isRelative: boolean;
}

/** A static re-export edge. exportedName is the name exposed by this file. */
export interface ReExportRecord {
  file: string;
  absolutePath: string;
  root: string;
  module: string;
  importedName?: string;
  exportedName: string;
  kind: 'named' | 'star' | 'namespace';
  isRelative: boolean;
}

export interface CallSite {
  id: string;
  sourceFunctionId: string | null;
  file: string;
  absolutePath: string;
  line: number;
  column?: number;
  raw: string;
  kind: 'call' | 'jsx';
  /** Undefined until graph resolution has run. */
  targetId?: string;
  status: 'resolved' | 'unknown';
  reason?: string;
  /** True only after the user explicitly accepts an AI suggestion. */
  aiGuessed?: boolean;
  attributes?: RenderAttribute[];
  possible?: boolean;
  condition?: string;
}

export interface TopLevelCall {
  file: string;
  absolutePath: string;
  line: number;
  raw: string;
  inMainGuard: boolean;
}

export interface LibraryInfo {
  name: string;
  module: string;
  description: string;
  builtIn: boolean;
  usedIn: string[];
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  /** Render edges describe JSX composition; call edges remain technical calls. */
  kind?: 'call' | 'render';
  unknown?: boolean;
  /** True only for an accepted AI resolution, never for a pending suggestion. */
  aiGuessed?: boolean;
  confidence?: RelationshipConfidence;
  condition?: string;
  dashed: boolean;
}

export interface DataFlowEdge {
  id: string;
  sourceId: string;
  targetId: string;
  sourceName: string;
  targetName: string;
  tag: string;
  kind: 'props' | 'return' | 'emit';
  properties: RenderAttribute[];
  confidence: RelationshipConfidence;
  condition?: string;
  line: number;
  /** All edges in this collection are static inferences, not AI output. */
  origin: 'static';
}

export interface AiSuggestion {
  callId: string;
  targetId: string;
  targetName: string;
  targetFile: string;
  reason: string;
}

export interface EntryPoint {
  id: string;
  name: string;
  file: string;
  reason: string;
  auto: boolean;
}

export interface FileInfo {
  file: string;
  absolutePath: string;
  language: SourceLanguage;
  functionCount: number;
  lineCount: number;
  hash: string;
}

export interface ProjectSummary {
  fileCount: number;
  functionCount: number;
  callCount: number;
  resolvedCallCount: number;
  unknownCallCount: number;
  libraryCount: number;
  languageCounts: Record<string, number>;
  linesOfCode: number;
}

export interface ProjectSnapshot {
  files: FileInfo[];
  functions: PublicFunction[];
  edges: GraphEdge[];
  callSites: CallSite[];
  /** Pending suggestions are never applied to edges or call sites. */
  aiSuggestions?: AiSuggestion[];
  dataFlow?: DataFlowEdge[];
  entryPoints: EntryPoint[];
  libraries: LibraryInfo[];
  summary: ProjectSummary;
  issues: ScanIssue[];
  truncated: boolean;
  generatedAt: number;
}

export interface ParsedFile {
  info: FileInfo;
  absolutePath: string;
  root: string;
  relativePath: string;
  language: SourceLanguage;
  source: string;
  functions: FunctionNode[];
  calls: CallSite[];
  imports: ImportRecord[];
  reExports?: ReExportRecord[];
  /** Host-only TypeScript/JavaScript path mappings. */
  pathAliases?: ModulePathAlias[];
  /** Host-only static React wrapper aliases. */
  jsxAliases?: JsxAliasRecord[];
  topLevelCalls: TopLevelCall[];
}
