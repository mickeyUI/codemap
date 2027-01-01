import type { FunctionNode } from '../types';
import { bodyOf, type SyntaxNode } from './syntax';

function cleanComment(lines: string[]): string {
  return lines.map((line) => line
    .replace(/^\s*\/\/\/?/, '')
    .replace(/^\s*#\s?/, '')
    .replace(/^\s*\/\*\*?/, '')
    .replace(/\*\/\s*$/, '')
    .replace(/^\s*\*\s?/, '')
    .trim()).join('\n').trim();
}

/** Read a contiguous line comment or block comment immediately above a node. */
export function leadingComment(source: string, row: number, python: boolean): string | undefined {
  const lines = source.split(/\r?\n/);
  let index = row - 1;
  while (index >= 0 && lines[index].trim() === '') {
    index -= 1;
  }
  if (index < 0) {
    return undefined;
  }
  const collected: string[] = [];
  const trimmed = lines[index].trim();
  if (trimmed.endsWith('*/')) {
    while (index >= 0) {
      collected.unshift(lines[index]);
      if (lines[index].includes('/*')) {
        break;
      }
      index -= 1;
    }
  } else {
    const marker = python ? /^\s*#/ : /^\s*\/\//;
    while (index >= 0 && marker.test(lines[index])) {
      collected.unshift(lines[index]);
      index -= 1;
    }
  }
  const comment = cleanComment(collected);
  return comment || undefined;
}

function pythonDocstring(body: SyntaxNode | undefined): string | undefined {
  const first = body?.namedChildren.find((node) => node.type !== 'comment');
  if (!first || first.type !== 'expression_statement') {
    return undefined;
  }
  const stringNode = first.namedChildren.find((node) => node.type === 'string');
  if (!stringNode) {
    return undefined;
  }
  let content = stringNode.text.replace(/^[rubfRUBF]{0,2}/, '');
  for (const quote of ['"""', "'''", '"', "'"]) {
    if (content.startsWith(quote) && content.endsWith(quote) && content.length >= quote.length * 2) {
      content = content.slice(quote.length, -quote.length);
      break;
    }
  }
  return content.trim() || undefined;
}

export function descriptionFor(
  functionNode: SyntaxNode,
  source: string,
  signature: string,
  language: FunctionNode['language']
): Pick<FunctionNode, 'description' | 'descriptionSource'> {
  const python = language === 'python';
  const body = bodyOf(functionNode);
  const docstring = python ? pythonDocstring(body) : undefined;
  if (docstring) {
    return { description: docstring, descriptionSource: 'docstring' };
  }
  const anchor = functionNode.parent?.type === 'decorated_definition' ? functionNode.parent : functionNode;
  const comment = leadingComment(source, anchor.startPosition.row, python);
  if (comment) {
    return { description: comment, descriptionSource: 'comment' };
  }
  return { description: signature, descriptionSource: 'signature' };
}
