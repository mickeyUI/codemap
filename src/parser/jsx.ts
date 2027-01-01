import type { RenderAttribute } from '../types';
import { normalizeText, oneBasedColumn, oneBasedLine, type SyntaxNode } from './syntax';

export const JSX_ROOTS = new Set(['jsx_element', 'jsx_self_closing_element', 'jsx_fragment']);

export function jsxTagName(node: SyntaxNode): string {
  if (node.type === 'jsx_fragment') return 'Fragment';
  const opening = node.type === 'jsx_element' ? node.childForFieldName('open_tag') : node;
  return opening?.childForFieldName('name')?.text ?? node.childForFieldName('name')?.text ?? 'element';
}

/** Extract literal, expression, boolean, and spread JSX attributes without evaluating them. */
export function extractJsxAttributes(opening: SyntaxNode | null | undefined): RenderAttribute[] {
  if (!opening) return [];
  const result: RenderAttribute[] = [];
  for (const child of opening.namedChildren) {
    if (child.type === 'jsx_attribute') {
      const name = child.namedChildren[0]?.text;
      if (!name) continue;
      const valueNode = child.namedChildren[1];
      result.push({
        name,
        value: normalizeText(valueNode?.text ?? 'true', 160),
        line: oneBasedLine(child),
        kind: valueNode ? 'value' : 'boolean'
      });
    } else if (child.type === 'jsx_spread_attribute') {
      const expression = child.namedChildren[0]?.text ?? child.text.replace(/^\{\s*\.\.\./, '').replace(/\}\s*$/, '');
      result.push({ name: `...${expression}`, value: normalizeText(expression, 160), line: oneBasedLine(child), kind: 'spread' });
    } else if (child.type === 'jsx_expression' && /^\s*\{\s*\.\.\./.test(child.text)) {
      const spread = child.namedChildren.find((node) => node.type === 'spread_element');
      const expression = spread?.namedChildren[0]?.text ?? spread?.text.replace(/^\.\.\./, '') ?? child.text.replace(/^\{\s*\.\.\./, '').replace(/\}\s*$/, '');
      result.push({ name: `...${expression}`, value: normalizeText(expression, 160), line: oneBasedLine(child), kind: 'spread' });
    }
  }
  return result;
}

export interface JsxCondition {
  possible: boolean;
  condition?: string;
}

/**
 * Mark JSX below ternaries, logical operators, and conditional statements as
 * possible. The boundary prevents a component's own condition from leaking
 * into another component's render tree.
 */
export function jsxCondition(node: SyntaxNode, boundary?: SyntaxNode): JsxCondition {
  let possible = false;
  let condition: string | undefined;
  let current = node.parent;
  while (current && current !== boundary) {
    if (current.type === 'ternary_expression') {
      possible = true;
      condition ??= normalizeText(current.childForFieldName('condition')?.text ?? current.text, 120);
    } else if (current.type === 'binary_expression' && /&&|\|\|/.test(current.text)) {
      possible = true;
      condition ??= normalizeText(current.childForFieldName('left')?.text ?? current.text, 120);
    } else if (current.type === 'if_statement' || current.type === 'switch_statement' || current.type === 'switch_case') {
      possible = true;
      condition ??= normalizeText(current.childForFieldName('condition')?.text ?? current.text.split('\n')[0], 120);
    }
    current = current.parent;
  }
  return { possible, condition };
}

export function jsxLocation(node: SyntaxNode): { line: number; column: number } {
  return { line: oneBasedLine(node), column: oneBasedColumn(node) };
}
