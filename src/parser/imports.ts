import Parser from 'web-tree-sitter';
import type { DiscoveredFile, ImportRecord, ReExportRecord } from '../types';
import { descendants, walkNodes, type SyntaxNode } from './syntax';
import { commonJsExportTarget, propertyName, requireMember, requireModule } from './commonJs';

function stringValue(node: SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  const fragment = node.namedChildren.find((child) => child.type === 'string_fragment');
  return (fragment?.text ?? node.text).replace(/^['"]|['"]$/g, '');
}

function pythonModuleName(node: SyntaxNode): string {
  return node.text.replace(/\s+/g, '');
}

function record(file: DiscoveredFile, values: Partial<ImportRecord> & Pick<ImportRecord, 'module' | 'localName'>): ImportRecord {
  return {
    file: file.relativePath,
    absolutePath: file.absolutePath,
    root: file.root,
    kind: 'import',
    importKind: 'module',
    isRelative: false,
    ...values
  };
}

function pythonImports(root: SyntaxNode, file: DiscoveredFile): ImportRecord[] {
  const result: ImportRecord[] = [];
  for (const statement of descendants(root, new Set(['import_statement', 'import_from_statement']))) {
    if (statement.type === 'import_statement') {
      for (const name of statement.namedChildren.filter((node) => node.type === 'dotted_name' || node.type === 'aliased_import')) {
        const aliased = name.type === 'aliased_import';
        const module = pythonModuleName(aliased ? name.childForFieldName('name')! : name);
        const alias = aliased ? name.childForFieldName('alias')?.text : undefined;
        result.push(record(file, {
          module,
          localName: alias ?? module.split('.')[0],
          alias,
          importKind: 'module'
        }));
      }
    } else {
      const moduleNode = statement.childForFieldName('module_name') ?? undefined;
      if (!moduleNode) continue;
      const module = pythonModuleName(moduleNode);
      const isRelative = module.startsWith('.');
      const names = statement.namedChildren.filter((node) => node !== moduleNode && (node.type === 'dotted_name' || node.type === 'aliased_import'));
      for (const name of names) {
        const aliased = name.type === 'aliased_import';
        const imported = pythonModuleName(aliased ? name.childForFieldName('name')! : name);
        const alias = aliased ? name.childForFieldName('alias')!.text : undefined;
        result.push(record(file, {
          module,
          importedName: imported,
          localName: alias ?? imported,
          alias,
          importKind: 'named',
          isRelative
        }));
      }
      if (names.length === 0) {
        result.push(record(file, {
          module,
          localName: module.split('.').pop() ?? module,
          importKind: 'module',
          isRelative
        }));
      }
    }
  }
  return result;
}

function patternIdentifier(node: SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'identifier') return node.text;
  if (node.type === 'object_assignment_pattern') {
    return patternIdentifier(node.childForFieldName('left') ?? node.namedChildren[0]);
  }
  return undefined;
}

function requireRecord(file: DiscoveredFile, module: string, localName: string, importedName?: string, alias?: string): ImportRecord {
  return record(file, {
    module,
    localName,
    importedName,
    alias,
    kind: 'require',
    importKind: importedName ? 'named' : 'require',
    isRelative: module.startsWith('.')
  });
}

function commonJsImports(root: SyntaxNode, file: DiscoveredFile): ImportRecord[] {
  const result: ImportRecord[] = [];
  walkNodes(root, (node) => {
    if (node.type !== 'variable_declarator') return;
    const name = node.childForFieldName('name');
    const value = node.childForFieldName('value');
    if (!name || !value) return;
    const module = requireModule(value);
    if (module && name.type === 'identifier') {
      result.push(requireRecord(file, module, name.text));
      return;
    }
    const member = requireMember(value);
    if (member && name.type === 'identifier') {
      result.push(requireRecord(file, member.module, name.text, member.importedName, name.text === member.importedName ? undefined : name.text));
      return;
    }
    if (!module || name.type !== 'object_pattern') return;
    for (const property of name.namedChildren) {
      let importedName: string | undefined;
      let localName: string | undefined;
      if (property.type === 'shorthand_property_identifier_pattern') {
        importedName = property.text;
        localName = importedName;
      } else if (property.type === 'pair_pattern') {
        importedName = propertyName(property.childForFieldName('key')) ?? property.namedChildren[0]?.text;
        localName = patternIdentifier(property.childForFieldName('value') ?? property.namedChildren[property.namedChildren.length - 1]);
      } else if (property.type === 'object_assignment_pattern') {
        const match = property.text.match(/^([A-Za-z_$][\w$]*)\s*=/);
        importedName = match?.[1];
        localName = importedName;
      }
      // Rest properties and computed/dynamic destructuring are deliberately
      // left unknown instead of inventing an export name.
      if (importedName && localName && /^[A-Za-z_$][\w$]*$/.test(localName)) {
        result.push(requireRecord(file, module, localName, importedName, localName === importedName ? undefined : localName));
      }
    }
  });
  return result;
}

function javascriptImports(root: SyntaxNode, file: DiscoveredFile): ImportRecord[] {
  const result: ImportRecord[] = [];
  for (const statement of descendants(root, new Set(['import_statement']))) {
    if (/^\s*import\s+type\b/.test(statement.text)) continue;
    const module = stringValue(statement.childForFieldName('source'));
    if (!module) continue;
    const isRelative = module.startsWith('.');
    const clause = statement.namedChildren.find((child) => child.type === 'import_clause');
    if (!clause) {
      result.push(record(file, { module, localName: module, importKind: 'module', isRelative }));
      continue;
    }
    for (const child of clause.namedChildren) {
      if (child.type === 'identifier') {
        result.push(record(file, { module, localName: child.text, importKind: 'default', isRelative }));
      } else if (child.type === 'namespace_import') {
        const local = child.namedChildren.find((item) => item.type === 'identifier')?.text ?? child.text.replace(/^\*\s*as\s*/, '');
        result.push(record(file, { module, localName: local, importKind: 'namespace', isRelative }));
      } else if (child.type === 'named_imports') {
        for (const specifier of child.namedChildren.filter((item) => item.type === 'import_specifier')) {
          if (/^type\s/.test(specifier.text)) continue;
          const imported = specifier.childForFieldName('name')?.text ?? specifier.namedChildren[0]?.text;
          const alias = specifier.childForFieldName('alias')?.text;
          if (imported) {
            result.push(record(file, {
              module,
              importedName: imported,
              localName: alias ?? imported,
              alias,
              importKind: 'named',
              isRelative
            }));
          }
        }
      }
    }
  }
  result.push(...commonJsImports(root, file));
  return result;
}

function reExportRecord(file: DiscoveredFile, values: Partial<ReExportRecord> & Pick<ReExportRecord, 'module' | 'exportedName' | 'kind'>): ReExportRecord {
  return {
    file: file.relativePath,
    absolutePath: file.absolutePath,
    root: file.root,
    isRelative: values.module.startsWith('.'),
    ...values
  };
}

function commonJsReExports(root: SyntaxNode, file: DiscoveredFile): ReExportRecord[] {
  const result: ReExportRecord[] = [];
  walkNodes(root, (node) => {
    if (node.type !== 'assignment_expression') return;
    const target = commonJsExportTarget(node.childForFieldName('left'));
    if (!target) return;
    const right = node.childForFieldName('right');
    const member = requireMember(right);
    const directModule = requireModule(right);
    const module = member?.module ?? (target.wholeModule ? directModule : undefined);
    const importedName = member?.importedName ?? (target.wholeModule ? 'default' : undefined);
    if (!module || !importedName) return;
    result.push(reExportRecord(file, {
      module,
      importedName,
      exportedName: target.exportedName,
      kind: 'named'
    }));
  });
  return result;
}

function javascriptReExports(root: SyntaxNode, file: DiscoveredFile): ReExportRecord[] {
  const result: ReExportRecord[] = [];
  for (const statement of descendants(root, new Set(['export_statement']))) {
    if (/^\s*export\s+type\b/.test(statement.text)) continue;
    const module = stringValue(statement.childForFieldName('source'));
    if (!module) continue;
    const clause = statement.namedChildren.find((child) => child.type === 'export_clause');
    if (clause) {
      for (const specifier of clause.namedChildren.filter((child) => child.type === 'export_specifier')) {
        if (/^type\s/.test(specifier.text)) continue;
        const importedName = specifier.childForFieldName('name')?.text;
        const exportedName = specifier.childForFieldName('alias')?.text ?? importedName;
        if (!importedName || !exportedName) continue;
        result.push(reExportRecord(file, {
          module,
          importedName,
          exportedName,
          kind: 'named'
        }));
      }
    } else {
      const namespace = statement.text.match(/^\s*export\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from/);
      if (namespace) {
        result.push(reExportRecord(file, { module, exportedName: namespace[1], kind: 'namespace' }));
      } else if (/^\s*export\s+\*\s+from/.test(statement.text)) {
        result.push(reExportRecord(file, { module, exportedName: '*', kind: 'star' }));
      }
    }
  }
  result.push(...commonJsReExports(root, file));
  return result;
}

export function extractImports(tree: Parser.Tree, file: DiscoveredFile): ImportRecord[] {
  return file.language === 'python' ? pythonImports(tree.rootNode, file) : javascriptImports(tree.rootNode, file);
}

export function extractReExports(tree: Parser.Tree, file: DiscoveredFile): ReExportRecord[] {
  return file.language === 'python' ? [] : javascriptReExports(tree.rootNode, file);
}
