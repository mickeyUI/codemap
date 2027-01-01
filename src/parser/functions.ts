import { createHash } from 'node:crypto';
import Parser from 'web-tree-sitter';
import type { DiscoveredFile, FunctionNode } from '../types';
import { descriptionFor } from './descriptions';
import { extractControlFlow, extractControlFlowTree } from './controlFlow';
import { extractRenderTree, hasJsx } from './renderTree';
import { extractComponentSemantics } from './semantics';
import { commonJsExportTarget, propertyName } from './commonJs';
import {
  ancestor,
  bodyOf,
  functionId,
  functionName,
  isAsync,
  isExported,
  isFunctionNode,
  normalizeText,
  oneBasedColumn,
  oneBasedLine,
  qualifiedFunctionName,
  walkNodes
} from './syntax';

function isDefaultExport(node: Parser.SyntaxNode): boolean {
  const exportNode = ancestor(node, (candidate) => candidate.type === 'export_statement');
  if (!exportNode) {
    return false;
  }
  const declaration = exportNode.childForFieldName('declaration');
  const beforeDeclaration = declaration
    ? exportNode.text.slice(0, declaration.startIndex - exportNode.startIndex)
    : exportNode.text;
  return /(^|\s)default(\s|$)/.test(beforeDeclaration);
}

function localFunctionName(node: Parser.SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'identifier') return node.text;
  if (!isFunctionNode(node)) return undefined;
  const name = functionName(node)?.name;
  return name && /^[A-Za-z_$][\w$]*$/.test(name) ? name : undefined;
}

function commonJsObjectExportEntries(node: Parser.SyntaxNode): Array<{ localName: string; exportedName: string }> {
  const result: Array<{ localName: string; exportedName: string }> = [];
  for (const property of node.namedChildren) {
    if (property.type === 'shorthand_property_identifier') {
      result.push({ localName: property.text, exportedName: property.text });
      continue;
    }
    if (property.type !== 'pair') continue;
    const exportedName = propertyName(property.childForFieldName('key')) ?? property.namedChildren[0]?.text;
    const value = property.childForFieldName('value') ?? property.namedChildren[property.namedChildren.length - 1];
    const localName = localFunctionName(value);
    if (exportedName && localName) result.push({ localName, exportedName });
  }
  return result;
}

/**
 * Record exports written after the declaration as well as direct `export`
 * declarations. This covers the common React pattern `export default Sidebar`
 * and export lists such as `export { Sidebar, Card as default }`.
 */
function exportNamesByLocalName(tree: Parser.Tree): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  const add = (localName: string | undefined, exportedName: string | undefined) => {
    if (!localName || !exportedName) return;
    const names = result.get(localName) ?? new Set<string>();
    names.add(exportedName);
    result.set(localName, names);
  };
  walkNodes(tree.rootNode, (node) => {
    if (node.type !== 'export_statement' || /^export\s+type\s/.test(node.text)) return;
    // A re-export from another module does not export a local declaration.
    if (node.childForFieldName('source')) return;
    const clause = node.namedChildren.find((child) => child.type === 'export_clause');
    if (clause) {
      walkNodes(clause, (specifier) => {
        if (specifier.type !== 'export_specifier' || /^type\s/.test(specifier.text)) return;
        const localName = specifier.childForFieldName('name')?.text;
        const exportedName = specifier.childForFieldName('alias')?.text ?? localName;
        add(localName, exportedName);
      });
      return;
    }
    if (!node.childForFieldName('declaration') && /(^|\s)default(\s|$)/.test(node.text)) {
      const identifier = node.namedChildren.find((child) => child.type === 'identifier');
      add(identifier?.text, 'default');
    }
  });

  // CommonJS exports are static aliases too. Only literal object properties
  // and named function values are mapped; computed/dynamic values stay unknown.
  walkNodes(tree.rootNode, (node) => {
    if (node.type !== 'assignment_expression') return;
    const target = commonJsExportTarget(node.childForFieldName('left'));
    if (!target) return;
    const right = node.childForFieldName('right');
    if (target.wholeModule && right?.type === 'object') {
      for (const entry of commonJsObjectExportEntries(right)) add(entry.localName, entry.exportedName);
      return;
    }
    const localName = localFunctionName(right);
    if (localName) add(localName, target.exportedName);
  });
  return result;
}

/** Extract only static declarations; source is never evaluated. */
export function extractFunctions(tree: Parser.Tree, file: DiscoveredFile, source: string): FunctionNode[] {
  const result: FunctionNode[] = [];
  const hash = createHash('sha256').update(source).digest('hex');
  const exportNames = exportNamesByLocalName(tree);
  walkNodes(tree.rootNode, (node) => {
    if (!isFunctionNode(node)) {
      return;
    }
    const body = bodyOf(node);
    // TypeScript overload signatures have no body and are not callable
    // implementations, so they do not become graph nodes.
    if (!body) {
      return;
    }
    const details = functionName(node);
    if (!details || !details.name || /[{}[\]()]/.test(details.name)) {
      return;
    }
    const qualifiedName = qualifiedFunctionName(node, details.name);
    const id = functionId(file.relativePath, qualifiedName, node);
    const signature = normalizeText(source.slice(node.startIndex, body.startIndex).replace(/:\s*$/, ''), 300);
    const renderTree = extractRenderTree(node);
    // React components use uppercase names. Do not classify every TSX function
    // with nested JSX (for example renderApp or an event handler) as a component.
    const isComponent = Boolean(renderTree) && hasJsx(node) && /^[A-Z]/.test(details.name);
    const description = descriptionFor(node, source, signature || details.name, file.language);
    const component = isComponent ? extractComponentSemantics(node, renderTree, description) : undefined;
    const names = new Set(exportNames.get(details.name) ?? []);
    const directlyExported = Boolean(ancestor(node, (candidate) => candidate.type === 'export_statement'));
    if (directlyExported) names.add(isDefaultExport(node) ? 'default' : details.name);
    const exportedNames = [...names].sort();
    result.push({
      id,
      file: file.relativePath,
      absolutePath: file.absolutePath,
      root: file.root,
      language: file.language,
      name: details.name,
      qualifiedName,
      kind: isComponent ? 'component' : details.kind,
      startLine: oneBasedLine(node),
      startColumn: oneBasedColumn(node),
      endLine: node.endPosition.row + 1,
      endColumn: node.endPosition.column + 1,
      signature: signature || details.name,
      ...description,
      isAsync: isAsync(node, source),
      isExported: exportedNames.length > 0 || isExported(node),
      isDefaultExport: exportedNames.includes('default') || isDefaultExport(node),
      exportNames: exportedNames,
      isComponent,
      ...(component ? { component } : {}),
      source: source.slice(node.startIndex, node.endIndex),
      contentHash: hash,
      controlFlow: extractControlFlow(node, source),
      flowTree: extractControlFlowTree(node, source),
      ...(renderTree ? { renderTree } : {})
    });
  });
  return result;
}
