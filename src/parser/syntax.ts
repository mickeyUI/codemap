import Parser from 'web-tree-sitter';

export type SyntaxNode = Parser.SyntaxNode;

export const FUNCTION_TYPES = new Set([
  'function_definition',
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'generator_function',
  'arrow_function',
  'method_definition'
]);

export const CLASS_TYPES = new Set(['class_definition', 'class_declaration']);

export function isFunctionNode(node: SyntaxNode): boolean {
  return FUNCTION_TYPES.has(node.type);
}

/** Iterate every node, including anonymous tokens such as async and await. */
export function walkNodes(root: SyntaxNode, visit: (node: SyntaxNode) => void, skip?: (node: SyntaxNode) => boolean): void {
  const stack: SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      continue;
    }
    if (node !== root && skip?.(node)) {
      continue;
    }
    visit(node);
    // Reverse order preserves source order for callers that rely on it.
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child) {
        stack.push(child);
      }
    }
  }
}

export function descendants(root: SyntaxNode, types: Set<string> | string[]): SyntaxNode[] {
  const wanted = new Set<string>(typeof types === 'string' ? [types] : types);
  const result: SyntaxNode[] = [];
  walkNodes(root, (node) => {
    if (wanted.has(node.type)) {
      result.push(node);
    }
  });
  return result;
}

export function ancestor(node: SyntaxNode, predicate: (node: SyntaxNode) => boolean): SyntaxNode | undefined {
  let current = node.parent;
  while (current) {
    if (predicate(current)) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

export function classContext(node: SyntaxNode): string | undefined {
  const classNode = ancestor(node, (candidate) => CLASS_TYPES.has(candidate.type));
  if (!classNode) {
    return undefined;
  }
  return classNode.childForFieldName('name')?.text;
}

export function isExported(node: SyntaxNode): boolean {
  return Boolean(ancestor(node, (candidate) => candidate.type === 'export_statement'));
}

export function isAsync(node: SyntaxNode, source: string): boolean {
  if (node.children.some((child) => child.type === 'async')) {
    return true;
  }
  return /^\s*async\b/.test(source.slice(node.startIndex, Math.min(node.endIndex, node.startIndex + 100)));
}

export function normalizeText(text: string, maximum = 240): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > maximum ? `${normalized.slice(0, maximum - 1)}…` : normalized;
}

export function oneBasedLine(node: SyntaxNode): number {
  return node.startPosition.row + 1;
}

export function oneBasedColumn(node: SyntaxNode): number {
  return node.startPosition.column + 1;
}

export function functionId(file: string, qualifiedName: string, node: SyntaxNode): string {
  return `${file}::${qualifiedName}::${oneBasedLine(node)}:${oneBasedColumn(node)}`;
}

export function isReactWrapperName(name: string): boolean {
  return /^(?:React\.)?(?:memo|forwardRef|lazy)$/.test(name);
}

export function isReactRenderWrapperName(name: string): boolean {
  return /^(?:React\.)?(?:memo|forwardRef)$/.test(name);
}

/** Find the nearest named assignment for an anonymous function or arrow. */
export function assignedName(node: SyntaxNode): string | undefined {
  const parent = node.parent;
  if (!parent) {
    return undefined;
  }
  if (parent.type === 'variable_declarator') {
    return parent.childForFieldName('name')?.text;
  }
  if (parent.type === 'assignment_expression') {
    const left = parent.childForFieldName('left')?.text.replace(/\s+/g, '');
    if (left === 'module.exports') return 'default';
    const commonJsName = left?.match(/^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$/)?.[1];
    return commonJsName ?? left;
  }
  if (parent.type === 'pair') {
    return parent.childForFieldName('key')?.text;
  }
  if (parent.type === 'public_field_definition' || parent.type === 'field_definition') {
    return parent.childForFieldName('name')?.text;
  }

  // React wrapper callbacks have an explicit variable name even though their
  // immediate parent is the wrapper's arguments node. Do not apply this to
  // unrelated anonymous callbacks or to lazy's dynamic-import callback.
  const call = parent.type === 'arguments' ? parent.parent : parent.type === 'call_expression' ? parent : undefined;
  const declaration = call?.parent;
  if (call?.type === 'call_expression' && declaration?.type === 'variable_declarator'
    && declaration.childForFieldName('value')?.id === call.id) {
    const wrapper = call.childForFieldName('function')?.text;
    if (wrapper && isReactRenderWrapperName(wrapper)) {
      const name = declaration.childForFieldName('name')?.text;
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) return name;
    }
  }
  return undefined;
}

export function functionName(node: SyntaxNode): { name: string; kind: 'function' | 'method' } | undefined {
  const explicit = node.childForFieldName('name')?.text;
  if (explicit) {
    const isMethod = node.type === 'method_definition' || Boolean(classContext(node));
    return { name: explicit, kind: isMethod ? 'method' : 'function' };
  }
  const assigned = assignedName(node);
  if (assigned) {
    const isMethod = Boolean(classContext(node));
    return { name: assigned, kind: isMethod ? 'method' : 'function' };
  }
  return undefined;
}

export function qualifiedFunctionName(node: SyntaxNode, name: string): string {
  const className = classContext(node);
  return className ? `${className}.${name}` : name;
}

export function bodyOf(node: SyntaxNode): SyntaxNode | undefined {
  return node.childForFieldName('body') ?? undefined;
}

export function sourceSlice(source: string, node: SyntaxNode): string {
  return source.slice(node.startIndex, node.endIndex);
}
