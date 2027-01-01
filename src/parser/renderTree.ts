import type { RenderNode } from '../types';
import { extractJsxAttributes, JSX_ROOTS, jsxCondition, jsxLocation, jsxTagName } from './jsx';
import { isFunctionNode, normalizeText, walkNodes, type SyntaxNode } from './syntax';

function outermostJsxRoots(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  const visit = (current: SyntaxNode) => {
    if (JSX_ROOTS.has(current.type)) {
      result.push(current);
      return;
    }
    // A callback's returned JSX belongs to that callback, not directly to the
    // surrounding component's render tree.
    if (isFunctionNode(current)) return;
    for (const child of current.namedChildren) visit(child);
  };
  if (JSX_ROOTS.has(node.type)) return [node];
  for (const child of node.namedChildren) visit(child);
  return result;
}

function directJsxChildren(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  for (const child of node.namedChildren) {
    if (JSX_ROOTS.has(child.type)) {
      result.push(child);
    } else if (child.type === 'jsx_expression' || child.type === 'jsx_expression_container') {
      // Conditional and logical expressions can render more than one possible
      // component. Keep each outermost root instead of keeping only the first.
      result.push(...outermostJsxRoots(child));
    }
  }
  return result;
}

function build(
  node: SyntaxNode,
  boundary: SyntaxNode,
  inheritedPossible = false,
  inheritedCondition: string | undefined = undefined
): RenderNode {
  const opening = node.type === 'jsx_element' ? node.childForFieldName('open_tag') : node;
  const attributes = extractJsxAttributes(opening);
  const ownCondition = jsxCondition(node, boundary);
  const possible = inheritedPossible || ownCondition.possible;
  const condition = ownCondition.condition ?? inheritedCondition;
  const location = jsxLocation(node);
  return {
    tag: jsxTagName(node),
    ...location,
    ...(attributes.length > 0 ? { attributes } : {}),
    ...(possible ? { possible: true } : {}),
    ...(condition ? { condition } : {}),
    children: directJsxChildren(node).map((child) => build(child, boundary, possible, condition))
  };
}

function returnStatements(body: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  walkNodes(body, (node) => {
    if (node.type === 'return_statement') result.push(node);
  }, (node) => node !== body && isFunctionNode(node));
  return result;
}

/** Extract all outermost JSX returned by a function, including branches. */
export function extractRenderTree(functionNode: SyntaxNode): RenderNode | undefined {
  const body = functionNode.childForFieldName('body');
  if (!body) return undefined;

  const roots: SyntaxNode[] = [];
  if (JSX_ROOTS.has(body.type)) {
    roots.push(body);
  } else if (body.type === 'statement_block') {
    for (const returnNode of returnStatements(body)) {
      const argument = returnNode.childForFieldName('argument') ?? returnNode.namedChildren[0];
      if (argument) roots.push(...outermostJsxRoots(argument));
    }
    // Also support concise expression bodies and unusual expression statements.
    if (roots.length === 0) roots.push(...outermostJsxRoots(body));
  } else {
    roots.push(...outermostJsxRoots(body));
  }
  if (roots.length === 0) return undefined;

  // Multiple return/conditional roots need a transparent container. This
  // preserves every branch instead of silently dropping all but the first.
  if (roots.length > 1) {
    const children = roots.map((root) => build(root, body));
    const first = jsxLocation(roots[0]);
    return {
      tag: 'Fragment',
      ...first,
      possible: children.some((child) => child.possible) || returnStatements(body).length > 1,
      condition: children.find((child) => child.condition)?.condition,
      children
    };
  }
  return build(roots[0], body);
}

export function hasJsx(functionNode: SyntaxNode): boolean {
  const body = functionNode.childForFieldName('body');
  if (!body) return false;
  let found = false;
  walkNodes(body, (node) => {
    if (JSX_ROOTS.has(node.type)) found = true;
  }, (node) => node !== body && isFunctionNode(node));
  return found;
}

/** A compact static description used by semantic component details. */
export function renderSummary(renderTree: RenderNode | undefined): string {
  if (!renderTree) return 'No JSX return found';
  const tags: string[] = [];
  const visit = (node: RenderNode) => {
    if (tags.length >= 4) return;
    if (!['Fragment', 'React.Fragment', 'StrictMode', 'React.StrictMode'].includes(node.tag)) tags.push(node.tag);
    for (const child of node.children) visit(child);
  };
  visit(renderTree);
  return tags.length > 0 ? `Static JSX summary: renders ${normalizeText(tags.join(', '), 180)}` : 'Static JSX summary: fragment only';
}
