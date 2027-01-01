import Parser from 'web-tree-sitter';
import type { CallSite, DiscoveredFile, FunctionNode, RenderAttribute, TopLevelCall } from '../types';
import { extractJsxAttributes, jsxCondition, jsxLocation } from './jsx';
import { isFunctionNode, normalizeText, oneBasedColumn, oneBasedLine, walkNodes, type SyntaxNode } from './syntax';

function calleeOf(node: SyntaxNode): SyntaxNode | undefined {
  if (node.type === 'call' || node.type === 'call_expression') {
    return node.childForFieldName('function') ?? undefined;
  }
  if (node.type === 'new_expression') {
    return node.childForFieldName('constructor') ?? node.namedChildren[0] ?? undefined;
  }
  return undefined;
}

function jsxTag(node: SyntaxNode): string | undefined {
  const name = node.childForFieldName('name')?.text;
  if (!name) return undefined;
  const finalName = name.split('.').pop() ?? name;
  return /^[A-Z]/.test(finalName) ? name : undefined;
}

function makeCall(
  raw: string,
  kind: 'call' | 'jsx',
  node: SyntaxNode,
  file: DiscoveredFile,
  sourceFunctionId: string | null,
  sequence: number,
  boundary?: SyntaxNode
): CallSite {
  const location = jsxLocation(node);
  const condition = kind === 'jsx' ? jsxCondition(node, boundary) : { possible: false, condition: undefined };
  const attributes: RenderAttribute[] | undefined = kind === 'jsx' ? extractJsxAttributes(node) : undefined;
  return {
    id: `${sourceFunctionId ?? 'top-level'}::${file.relativePath}::${location.line}:${location.column}::${sequence}::${kind}`,
    sourceFunctionId,
    file: file.relativePath,
    absolutePath: file.absolutePath,
    ...location,
    raw: normalizeText(raw, 160),
    kind,
    status: 'unknown',
    ...(attributes && attributes.length > 0 ? { attributes } : {}),
    ...(condition.possible ? { possible: true, condition: condition.condition } : {})
  };
}

function collect(
  root: SyntaxNode,
  file: DiscoveredFile,
  sourceFunctionId: string | null,
  skipFunctions: boolean
): CallSite[] {
  const calls: CallSite[] = [];
  let sequence = 0;
  walkNodes(root, (node) => {
    const callee = calleeOf(node);
    if (callee) {
      calls.push(makeCall(callee.text, 'call', node, file, sourceFunctionId, sequence++));
    }
    if (node.type === 'jsx_opening_element' || node.type === 'jsx_self_closing_element') {
      const tag = jsxTag(node);
      if (tag) {
        calls.push(makeCall(tag, 'jsx', node, file, sourceFunctionId, sequence++, root));
      }
    }
  }, (node) => skipFunctions && node !== root && isFunctionNode(node));
  return calls;
}

export function extractCalls(
  tree: Parser.Tree,
  file: DiscoveredFile,
  functions: FunctionNode[]
): { calls: CallSite[]; topLevelCalls: TopLevelCall[] } {
  const calls: CallSite[] = [];
  for (const fn of functions) {
    // Reparse is avoided here: the syntax node is found by its source range in
    // the same tree. The function's source range identifies its body safely.
    const functionSyntax = findFunctionSyntax(tree.rootNode, fn);
    if (functionSyntax) {
      const body = functionSyntax.childForFieldName('body') ?? functionSyntax;
      calls.push(...collect(body, file, fn.id, true));
    }
  }
  const topLevel = collect(tree.rootNode, file, null, true);
  calls.push(...topLevel);
  const topLevelCalls: TopLevelCall[] = topLevel.map((call) => ({
    file: call.file,
    absolutePath: call.absolutePath,
    line: call.line,
    raw: call.raw,
    inMainGuard: isInMainGuard(findNodeAt(tree.rootNode, call.file, call.line, call.raw))
  }));
  return { calls, topLevelCalls };
}

function findFunctionSyntax(root: SyntaxNode, fn: FunctionNode): SyntaxNode | undefined {
  let found: SyntaxNode | undefined;
  walkNodes(root, (node) => {
    if (!found && isFunctionNode(node) && oneBasedLine(node) === fn.startLine && oneBasedColumn(node) === fn.startColumn) {
      found = node;
    }
  });
  return found;
}

function findNodeAt(root: SyntaxNode, _file: string, line: number, raw: string): SyntaxNode | undefined {
  let found: SyntaxNode | undefined;
  walkNodes(root, (node) => {
    if (!found && oneBasedLine(node) === line && node.text === raw) {
      found = node;
    }
  });
  return found;
}

function isInMainGuard(node: SyntaxNode | undefined): boolean {
  let current = node?.parent;
  while (current) {
    if (current.type === 'if_statement') {
      const condition = current.childForFieldName('condition')?.text ?? '';
      return /__name__/.test(condition) && /__main__/.test(condition);
    }
    current = current.parent;
  }
  return false;
}
