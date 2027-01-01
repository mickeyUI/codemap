import type { ControlFlowBranch, ControlFlowEvent, ControlFlowStep } from '../types';
import { ancestor, bodyOf, isAsync, isFunctionNode, normalizeText, oneBasedColumn, oneBasedLine, walkNodes, type SyntaxNode } from './syntax';

const CONDITION_TYPES = new Set(['if_statement', 'elif_clause']);
const LOOP_TYPES = new Set(['for_statement', 'while_statement', 'for_in_statement', 'do_statement']);
const TRY_TYPES = new Set(['try_statement']);
const CATCH_TYPES = new Set(['except_clause', 'catch_clause']);

function conditionLabel(node: SyntaxNode, source: string): string {
  if (node.type === 'elif_clause') {
    return `elif ${normalizeText(node.text, 100)}`;
  }
  const condition = node.childForFieldName('condition');
  return `if ${normalizeText(condition ? source.slice(condition.startIndex, condition.endIndex) : node.text, 100)}`;
}

function isEarlyReturn(node: SyntaxNode, body: SyntaxNode): boolean {
  let current = node.parent;
  while (current && current !== body) {
    if (CONDITION_TYPES.has(current.type) || LOOP_TYPES.has(current.type) || TRY_TYPES.has(current.type)) {
      return true;
    }
    current = current.parent;
  }
  const siblings = node.parent?.namedChildren ?? [];
  const index = siblings.findIndex((sibling) => sibling.id === node.id);
  return siblings.slice(index + 1).some((sibling) => sibling.type !== 'comment');
}

/**
 * Produce a source-ordered timeline rather than trying to draw a second CFG.
 * Nested functions are skipped so their returns and loops do not contaminate
 * the containing function's control flow.
 */
export function extractControlFlow(functionNode: SyntaxNode, source: string): ControlFlowEvent[] {
  const events: ControlFlowEvent[] = [];
  const body = bodyOf(functionNode);
  const root = body ?? functionNode;
  const name = functionNode.childForFieldName('name')?.text ?? 'function';
  const add = (type: ControlFlowEvent['type'], label: string, node: SyntaxNode) => {
    events.push({
      id: `pending-${events.length}`,
      type,
      label: normalizeText(label, 180),
      line: oneBasedLine(node),
      column: oneBasedColumn(node)
    });
  };

  add('start', `Start ${name}`, functionNode);
  if (/^\s*async\b/.test(source.slice(functionNode.startIndex, functionNode.startIndex + 100)) || functionNode.children.some((child) => child.type === 'async')) {
    add('async', 'async function', functionNode);
  }

  walkNodes(root, (node) => {
    if (node === root) {
      return;
    }
    if (CONDITION_TYPES.has(node.type)) {
      add('condition', conditionLabel(node, source), node);
    } else if (LOOP_TYPES.has(node.type)) {
      add('loop', normalizeText(node.text.split('\n')[0], 140), node);
    } else if (TRY_TYPES.has(node.type)) {
      add('try', 'try', node);
    } else if (CATCH_TYPES.has(node.type)) {
      add('catch', node.type === 'except_clause' ? 'except' : 'catch', node);
    } else if (node.type === 'return_statement') {
      add(isEarlyReturn(node, root) ? 'early-return' : 'return', isEarlyReturn(node, root) ? 'Early return' : 'Return', node);
    } else if (node.type === 'await' || node.type === 'await_expression') {
      add('await', 'await', node);
    }
  }, (node) => node !== root && isFunctionNode(node));

  add('end', `End ${name}`, functionNode);
  events.sort((a, b) => a.line - b.line || a.column - b.column || (a.type === 'start' ? -1 : b.type === 'end' ? 1 : 0));
  // The start and end are semantic boundaries even when a one-line function has
  // identical coordinates.
  const start = events.find((event) => event.type === 'start');
  const end = events.find((event) => event.type === 'end');
  const middle = events.filter((event) => event !== start && event !== end);
  return [start, ...middle, end].filter((event): event is ControlFlowEvent => Boolean(event)).map((event, index) => ({ ...event, id: `cf-${index}` }));
}

const FLOW_IF_TYPES = new Set(['if_statement', 'elif_clause']);
const FLOW_LOOP_TYPES = new Set(['for_statement', 'while_statement', 'for_in_statement', 'do_statement']);
const FLOW_BLOCK_TYPES = new Set(['statement_block', 'block']);

interface FlowRange {
  startLine: number;
  endLine: number;
}

function emptyRange(node: SyntaxNode): FlowRange {
  const line = node.endPosition.row + 1;
  return { startLine: line, endLine: line };
}

function makeFlowStep(
  node: SyntaxNode,
  type: ControlFlowEvent['type'],
  label: string,
  branches?: ControlFlowBranch[]
): ControlFlowStep {
  return {
    id: `flow-${node.id}`,
    type,
    label,
    line: oneBasedLine(node),
    column: oneBasedColumn(node),
    endLine: node.endPosition.row + 1,
    endColumn: node.endPosition.column + 1,
    ...(branches ? { branches } : {})
  };
}

function makeFlowBranch(
  node: SyntaxNode,
  kind: ControlFlowBranch['kind'],
  label: string,
  steps: ControlFlowStep[],
  range?: FlowRange
): ControlFlowBranch {
  return {
    id: `branch-${node.id}-${kind}`,
    kind,
    label,
    startLine: range?.startLine ?? oneBasedLine(node),
    endLine: range?.endLine ?? node.endPosition.row + 1,
    steps
  };
}

function flowBlock(node: SyntaxNode | undefined): SyntaxNode | undefined {
  if (!node) return undefined;
  return node.childForFieldName('body') ?? node.namedChildren.find((child) => FLOW_BLOCK_TYPES.has(child.type)) ?? undefined;
}

function collectAwaitSteps(node: SyntaxNode, source: string): ControlFlowStep[] {
  const result: ControlFlowStep[] = [];
  const seen = new Set<number>();
  walkNodes(node, (child) => {
    if (child.type !== 'await' && child.type !== 'await_expression') return;
    if (seen.has(child.id)) return;
    seen.add(child.id);
    result.push(makeFlowStep(child, 'await', normalizeText(child.text || source.slice(child.startIndex, child.endIndex), 100)));
  }, (child) => child !== node && isFunctionNode(child));
  return result.sort((a, b) => a.line - b.line || a.column - b.column);
}

function makeReturnFlowStep(node: SyntaxNode, container: SyntaxNode): ControlFlowStep {
  const insideBranch = Boolean(ancestor(node, (candidate) =>
    FLOW_IF_TYPES.has(candidate.type) || FLOW_LOOP_TYPES.has(candidate.type) || candidate.type === 'try_statement'
  ));
  const early = insideBranch || isEarlyReturn(node, container);
  return makeFlowStep(node, early ? 'early-return' : 'return', early ? 'Early return' : 'Return');
}

function makeIfFlowStep(node: SyntaxNode, source: string): ControlFlowStep {
  const condition = node.childForFieldName('condition');
  const label = node.type === 'elif_clause'
    ? `elif ${normalizeText(condition?.text || node.text, 100)}`
    : `if ${normalizeText(condition ? source.slice(condition.startIndex, condition.endIndex) : node.text, 100)}`;
  const consequence = node.childForFieldName('consequence')
    ?? node.childForFieldName('body')
    ?? node.namedChildren.find((child) => FLOW_BLOCK_TYPES.has(child.type));
  const alternative = node.childForFieldName('alternative');
  const thenSteps = consequence && consequence.id !== node.id ? statementFlowSteps(consequence, source) : [];
  const elseSteps = branchFlowSteps(alternative ?? undefined, source);
  const branches = [
    makeFlowBranch(consequence ?? node, 'then', 'then', thenSteps),
    alternative
      ? makeFlowBranch(branchBodyForRange(alternative), 'else', 'else', elseSteps)
      : makeFlowBranch(node, 'else', 'else', [], emptyRange(node))
  ];
  return makeFlowStep(node, 'condition', label, branches);
}

function branchBodyForRange(node: SyntaxNode): SyntaxNode {
  return flowBlock(node) ?? node;
}

function branchFlowSteps(node: SyntaxNode | undefined, source: string): ControlFlowStep[] {
  if (!node) return [];
  if (node.type === 'else_clause' || node.type === 'elif_clause') {
    const nestedIf = node.namedChildren.find((child) => FLOW_IF_TYPES.has(child.type));
    if (nestedIf) return [makeIfFlowStep(nestedIf, source)];
    if (node.type === 'elif_clause') return [makeIfFlowStep(node, source)];
  }
  const body = flowBlock(node) ?? node;
  return statementFlowSteps(body, source);
}

function makeLoopFlowStep(node: SyntaxNode, source: string): ControlFlowStep {
  const body = flowBlock(node);
  const branches = [
    makeFlowBranch(body ?? node, 'body', 'repeat', body ? statementFlowSteps(body, source) : []),
    makeFlowBranch(node, 'exit', 'exit', [], emptyRange(node))
  ];
  return makeFlowStep(node, 'loop', normalizeText(node.text.split('\n')[0], 140), branches);
}

function makeTryFlowStep(node: SyntaxNode, source: string): ControlFlowStep {
  const body = flowBlock(node);
  const branches: ControlFlowBranch[] = [
    makeFlowBranch(body ?? node, 'try', 'try', body ? statementFlowSteps(body, source) : [])
  ];
  for (const child of node.namedChildren) {
    if (child.type !== 'catch_clause' && child.type !== 'except_clause' && child.type !== 'finally_clause') continue;
    const kind = child.type === 'finally_clause' ? 'finally' : 'catch';
    const catchBody = flowBlock(child);
    const label = kind === 'catch' ? normalizeText(child.text.split('\n')[0], 90) : kind;
    branches.push(makeFlowBranch(catchBody ?? child, kind, label, catchBody ? statementFlowSteps(catchBody, source) : []));
  }
  return makeFlowStep(node, 'try', 'try', branches);
}

/** Convert direct statements into a branch-aware outline without entering nested functions. */
function statementFlowSteps(container: SyntaxNode, source: string): ControlFlowStep[] {
  const result: ControlFlowStep[] = [];
  for (const child of container.namedChildren) {
    if (child.type === 'comment' || isFunctionNode(child)) continue;
    if (FLOW_IF_TYPES.has(child.type)) {
      const condition = child.childForFieldName('condition');
      result.push(...(condition ? collectAwaitSteps(condition, source) : []));
      result.push(makeIfFlowStep(child, source));
    } else if (FLOW_LOOP_TYPES.has(child.type)) {
      result.push(makeLoopFlowStep(child, source));
    } else if (child.type === 'try_statement') {
      result.push(makeTryFlowStep(child, source));
    } else if (child.type === 'return_statement') {
      result.push(...collectAwaitSteps(child, source));
      result.push(makeReturnFlowStep(child, container));
    } else {
      result.push(...collectAwaitSteps(child, source));
    }
  }
  return result.sort((a, b) => a.line - b.line || a.column - b.column);
}

/**
 * Optional structured outline used by the visual flow. The original flat event
 * list remains unchanged for details and for snapshots without this metadata.
 */
export function extractControlFlowTree(functionNode: SyntaxNode, source: string): ControlFlowStep[] {
  const body = bodyOf(functionNode);
  if (!body) return [];
  const steps = statementFlowSteps(body, source);
  if (isAsync(functionNode, source)) {
    steps.unshift(makeFlowStep(functionNode, 'async', 'async function'));
  }
  return steps;
}
