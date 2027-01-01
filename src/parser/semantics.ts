import type { ComponentChild, ComponentEmit, ComponentProp, ComponentReturn, ComponentSemantics, ComponentState, RenderNode } from '../types';
import { extractJsxAttributes, jsxCondition } from './jsx';
import { normalizeText, oneBasedLine, walkNodes, type SyntaxNode } from './syntax';

const TRANSPARENT = new Set(['Fragment', 'React.Fragment', 'StrictMode', 'React.StrictMode']);

function componentTag(tag: string): boolean {
  const finalName = tag.split('.').pop() ?? tag;
  return !TRANSPARENT.has(tag) && /^[A-Z]/.test(finalName);
}

function typeProperties(typeText: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (!typeText) return result;
  const body = typeText.match(/\{([\s\S]*)\}/)?.[1] ?? '';
  for (const match of body.matchAll(/([A-Za-z_$][\w$]*)(\?)?\s*:\s*([^;}\n]+)/g)) {
    result.set(match[1], normalizeText(match[3], 100));
  }
  return result;
}

function optionalTypeProperties(typeText: string | undefined): Set<string> {
  const result = new Set<string>();
  if (!typeText) return result;
  const body = typeText.match(/\{([\s\S]*)\}/)?.[1] ?? '';
  for (const match of body.matchAll(/([A-Za-z_$][\w$]*)(\?)?\s*:\s*([^;}\n]+)/g)) {
    if (match[2]) result.add(match[1]);
  }
  return result;
}

function parameterType(parameter: SyntaxNode): string | undefined {
  const annotation = parameter.childForFieldName('type') ?? parameter.namedChildren.find((node) => node.type === 'type_annotation');
  return annotation?.text.replace(/^\s*:\s*/, '').trim();
}

function parameterPattern(parameter: SyntaxNode): SyntaxNode | undefined {
  return parameter.childForFieldName('pattern') ?? parameter.namedChildren.find((node) =>
    ['object_pattern', 'identifier', 'array_pattern'].includes(node.type));
}

function extractProps(functionNode: SyntaxNode): ComponentProp[] {
  const parameters = functionNode.childForFieldName('parameters');
  if (!parameters) return [];
  const result: ComponentProp[] = [];
  for (const parameter of parameters.namedChildren) {
    if (!['required_parameter', 'optional_parameter', 'identifier'].includes(parameter.type)) continue;
    const pattern = parameterPattern(parameter);
    const type = parameterType(parameter);
    const properties = typeProperties(type);
    const optionalProperties = optionalTypeProperties(type);
    const optional = parameter.type === 'optional_parameter';
    if (!pattern) continue;
    if (pattern.type === 'object_pattern') {
      for (const property of pattern.namedChildren) {
        if (property.type === 'rest_pattern') {
          const name = property.namedChildren[0]?.text ?? property.text.replace(/^\.\.\./, '');
          result.push({ name: `...${name}`, required: false, line: oneBasedLine(property), kind: 'rest' });
        } else if (property.type === 'object_assignment_pattern') {
          const name = property.namedChildren[0]?.text;
          const defaultValue = property.namedChildren[1]?.text;
          if (name) result.push({
            name,
            type: properties.get(name),
            required: false,
            defaultValue: defaultValue ? normalizeText(defaultValue, 100) : undefined,
            line: oneBasedLine(property),
            kind: 'destructured'
          });
        } else if (property.type === 'shorthand_property_identifier_pattern' || property.type === 'property_identifier') {
          const name = property.text;
          result.push({ name, type: properties.get(name), required: !optional && !optionalProperties.has(name), line: oneBasedLine(property), kind: 'destructured' });
        } else if (property.type === 'pair_pattern' || property.type === 'pair_pattern_with_default') {
          const key = property.childForFieldName('key')?.text ?? property.namedChildren[0]?.text;
          const value = property.namedChildren[property.namedChildren.length - 1];
          if (key) result.push({
            name: key,
            type: properties.get(key),
            required: property.type !== 'pair_pattern_with_default' && !optionalProperties.has(key),
            defaultValue: property.type === 'pair_pattern_with_default' && value ? normalizeText(value.text, 100) : undefined,
            line: oneBasedLine(property),
            kind: 'destructured'
          });
        }
      }
    } else if (pattern.type === 'identifier') {
      result.push({
        name: pattern.text,
        type,
        required: !optional,
        line: oneBasedLine(pattern),
        kind: 'parameter'
      });
    }
  }
  return result;
}

function callName(node: SyntaxNode): string | undefined {
  const fn = node.childForFieldName('function');
  if (!fn) return undefined;
  return fn.type === 'member_expression' ? fn.childForFieldName('property')?.text : fn.text;
}

function extractStateAndHooks(functionNode: SyntaxNode): { state: ComponentState[]; hooks: { name: string; line: number }[] } {
  const body = functionNode.childForFieldName('body');
  if (!body) return { state: [], hooks: [] };
  const state: ComponentState[] = [];
  const hooks: { name: string; line: number }[] = [];
  walkNodes(body, (node) => {
    if (node.type !== 'call_expression') return;
    const name = callName(node);
    if (!name || !/^use[A-Z]/.test(name)) return;
    hooks.push({ name, line: oneBasedLine(node) });
    if (name !== 'useState' && name !== 'useReducer') return;
    const declarator = node.parent?.type === 'variable_declarator' ? node.parent : undefined;
    const pattern = declarator?.childForFieldName('name');
    if (declarator?.childForFieldName('value')?.id !== node.id || pattern?.type !== 'array_pattern') return;
    const identifiers = pattern.namedChildren.filter((child) => child.type === 'identifier');
    const args = node.childForFieldName('arguments')?.namedChildren ?? [];
    const initialIndex = name === 'useReducer' ? 1 : 0;
    state.push({
      name: identifiers[0]?.text ?? 'state',
      setter: identifiers[1]?.text,
      initialValue: args[initialIndex] ? normalizeText(args[initialIndex].text, 120) : undefined,
      line: oneBasedLine(declarator)
    });
  }, (node) => node !== body && ['arrow_function', 'function_expression', 'function_declaration'].includes(node.type));
  return { state, hooks };
}

function directChildren(renderTree: RenderNode): ComponentChild[] {
  const result: ComponentChild[] = [];
  const visit = (node: RenderNode) => {
    if (TRANSPARENT.has(node.tag)) {
      for (const child of node.children) visit(child);
      return;
    }
    result.push({
      tag: node.tag,
      line: node.line,
      component: componentTag(node.tag),
      possible: Boolean(node.possible),
      condition: node.condition
    });
    // A component's own render tree owns its children. Intrinsic elements are
    // included as direct JSX children but are not recursively flattened here.
  };
  // If the component returns another component directly, that root is its
  // direct rendered child. For an intrinsic root, inspect its children instead
  // of mistakenly reporting the wrapper itself as a child.
  if (componentTag(renderTree.tag)) {
    visit(renderTree);
  } else {
    for (const child of renderTree.children) visit(child);
  }
  return result;
}

function extractReturns(functionNode: SyntaxNode): ComponentReturn[] {
  const body = functionNode.childForFieldName('body');
  if (!body) return [];
  const result: ComponentReturn[] = [];
  if (body.type !== 'statement_block') {
    const condition = jsxCondition(body, functionNode);
    result.push({ line: oneBasedLine(body), expression: normalizeText(body.text, 160), possible: condition.possible });
    return result;
  }
  walkNodes(body, (node) => {
    if (node.type !== 'return_statement') return;
    const argument = node.childForFieldName('argument') ?? node.namedChildren[0];
    const condition = jsxCondition(node, body);
    result.push({
      line: oneBasedLine(node),
      expression: argument ? normalizeText(argument.text, 160) : 'undefined',
      possible: condition.possible
    });
  }, (node) => node !== body && ['arrow_function', 'function_expression', 'function_declaration'].includes(node.type));
  return result;
}

function extractEmits(renderTree: RenderNode | undefined): ComponentEmit[] {
  if (!renderTree) return [];
  const result: ComponentEmit[] = [];
  const visit = (node: RenderNode) => {
    if (componentTag(node.tag)) {
      for (const attribute of node.attributes ?? []) {
        if (!/^on[A-Z]/.test(attribute.name) || attribute.kind !== 'value') continue;
        const handler = attribute.value.replace(/^\{\s*/, '').replace(/\s*\}$/, '');
        if (!/^(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|function\b)/.test(handler)) continue;
        result.push({ name: attribute.name, handler, targetTag: node.tag, line: attribute.line });
      }
      // Do not confuse JSX children passed to this component with its own
      // render tree; nested callback props can still be inspected separately.
    }
    for (const child of node.children) visit(child);
  };
  visit(renderTree);
  return result;
}

export function extractComponentSemantics(
  functionNode: SyntaxNode,
  renderTree: RenderNode | undefined,
  description: { description: string; descriptionSource: 'docstring' | 'comment' | 'signature' | 'none' }
): ComponentSemantics | undefined {
  if (!renderTree) return undefined;
  const { state, hooks } = extractStateAndHooks(functionNode);
  return {
    purpose: description.descriptionSource === 'docstring' || description.descriptionSource === 'comment'
      ? description.description
      : `Static JSX component; inspect the render tree and props for its purpose.`,
    purposeSource: description.descriptionSource === 'docstring' || description.descriptionSource === 'comment' ? 'documentation' : 'static-inference',
    props: extractProps(functionNode),
    state,
    hooks,
    children: directChildren(renderTree),
    returns: extractReturns(functionNode),
    emits: extractEmits(renderTree)
  };
}

/** Exported for focused parser tests and data-flow inference. */
export { componentTag, extractJsxAttributes };
