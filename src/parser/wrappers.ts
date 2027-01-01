import Parser from 'web-tree-sitter';
import type { DiscoveredFile, JsxAliasRecord } from '../types';
import { stringLiteralValue } from './commonJs';
import { isReactWrapperName, walkNodes, type SyntaxNode } from './syntax';

function staticLazyModule(node: SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'call_expression' && node.childForFieldName('function')?.text === 'import') {
    const args = node.childForFieldName('arguments')?.namedChildren ?? [];
    return args.length === 1 ? stringLiteralValue(args[0]) : undefined;
  }
  if (node.type === 'arrow_function' || node.type === 'function_expression' || node.type === 'function_declaration') {
    const body = node.childForFieldName('body');
    if (!body) return undefined;
    if (body.type === 'statement_block') {
      for (const statement of body.namedChildren) {
        if (statement.type !== 'return_statement') continue;
        const argument = statement.childForFieldName('argument') ?? statement.namedChildren[0];
        const module = staticLazyModule(argument);
        if (module) return module;
      }
      return undefined;
    }
    return staticLazyModule(body);
  }
  return undefined;
}

/** Extract only explicit, statically recognizable React wrapper aliases. */
export function extractJsxAliases(tree: Parser.Tree, file: DiscoveredFile): JsxAliasRecord[] {
  const result: JsxAliasRecord[] = [];
  walkNodes(tree.rootNode, (node) => {
    if (node.type !== 'variable_declarator') return;
    const localName = node.childForFieldName('name')?.text;
    const value = node.childForFieldName('value');
    if (!localName || !/^[A-Za-z_$][\w$]*$/.test(localName) || value?.type !== 'call_expression') return;
    const wrapperText = value.childForFieldName('function')?.text;
    if (!wrapperText || !isReactWrapperName(wrapperText)) return;
    const wrapper = wrapperText.split('.').pop() as JsxAliasRecord['wrapper'];
    const firstArgument = value.childForFieldName('arguments')?.namedChildren[0];
    if (!firstArgument) return;
    const base = { file: file.relativePath, absolutePath: file.absolutePath, root: file.root, localName, wrapper };
    if (wrapper === 'lazy') {
      const module = staticLazyModule(firstArgument);
      if (module) {
        result.push({ ...base, module, importedName: 'default', isRelative: module.startsWith('.') });
      }
      return;
    }
    if (firstArgument.type === 'identifier' || firstArgument.type === 'member_expression') {
      result.push({ ...base, targetName: firstArgument.text.replace(/\s+/g, ''), isRelative: false });
    }
    // Arrow/function arguments are indexed under their explicit variable name
    // by assignedName; they do not need a lossy alias to another component.
  });
  return result;
}
