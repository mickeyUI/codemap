import type { SyntaxNode } from './syntax';

export function stringLiteralValue(node: SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type !== 'string') return undefined;
  const fragment = node.namedChildren.find((child) => child.type === 'string_fragment');
  return (fragment?.text ?? node.text).replace(/^['"]|['"]$/g, '');
}

export function propertyName(node: SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'property_identifier' || node.type === 'identifier') return node.text;
  return stringLiteralValue(node);
}

/** Return a module specifier only for a literal `require('...')` call. */
export function requireModule(node: SyntaxNode | null | undefined): string | undefined {
  if (node?.type !== 'call_expression' || node.childForFieldName('function')?.text !== 'require') return undefined;
  const args = node.childForFieldName('arguments')?.namedChildren ?? [];
  return args.length === 1 ? stringLiteralValue(args[0]) : undefined;
}

/** Return `require('./mod').name` without evaluating the member access. */
export function requireMember(node: SyntaxNode | null | undefined): { module: string; importedName: string } | undefined {
  if (node?.type !== 'member_expression') return undefined;
  const module = requireModule(node.childForFieldName('object'));
  const importedName = propertyName(node.childForFieldName('property'));
  return module && importedName ? { module, importedName } : undefined;
}

export interface CommonJsExportTarget {
  exportedName: string;
  /** True only for the whole `module.exports` object assignment. */
  wholeModule: boolean;
}

/** Recognize module.exports, exports.name, and module.exports.name. */
export function commonJsExportTarget(left: SyntaxNode | null | undefined): CommonJsExportTarget | undefined {
  if (!left) return undefined;
  if (left.text.replace(/\s+/g, '') === 'module.exports') return { exportedName: 'default', wholeModule: true };
  if (left.type !== 'member_expression') return undefined;
  const object = left.childForFieldName('object')?.text.replace(/\s+/g, '');
  if (object !== 'exports' && object !== 'module.exports') return undefined;
  const exportedName = propertyName(left.childForFieldName('property'));
  return exportedName ? { exportedName, wholeModule: false } : undefined;
}
