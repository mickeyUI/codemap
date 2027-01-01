import type { CallSite, DataFlowEdge, FunctionNode, RenderAttribute, RenderNode } from './types';

function isComponent(fn: FunctionNode | undefined): fn is FunctionNode {
  return Boolean(fn && (fn.isComponent || (fn.renderTree && /^[A-Z]/.test(fn.name))));
}

function callbackHandler(attribute: RenderAttribute): string | undefined {
  if (attribute.kind !== 'value' || !/^on[A-Z]/.test(attribute.name)) return undefined;
  const handler = attribute.value.replace(/^\{\s*/, '').replace(/\s*\}$/, '');
  return /^(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|function\b)/.test(handler)
    ? handler
    : undefined;
}

function findRenderNode(root: RenderNode | undefined, call: CallSite): RenderNode | undefined {
  if (!root) return undefined;
  if (root.tag === call.raw && root.line === call.line && (call.column === undefined || root.column === call.column)) return root;
  for (const child of root.children) {
    const found = findRenderNode(child, call);
    if (found) return found;
  }
  return undefined;
}

function childrenAttribute(node: RenderNode | undefined): RenderAttribute | undefined {
  if (!node || node.children.length === 0) return undefined;
  const names = node.children.map((child) => child.tag).join(', ');
  return { name: 'children', value: names, line: node.line, kind: 'value' };
}

/**
 * Infer only relationships supported by resolved JSX and source metadata.
 * Props flow parent -> child; returned JSX and possible callback emissions flow
 * child -> parent. No edge is emitted for an unresolved target or an AI-reviewed
 * target; the latter remains a dashed AI relationship, not a static inference.
 */
export function inferDataFlow(files: { functions: FunctionNode[] }[], callSites: CallSite[]): DataFlowEdge[] {
  const functions = new Map(files.flatMap((file) => file.functions).map((fn) => [fn.id, fn]));
  const result: DataFlowEdge[] = [];
  const seen = new Set<string>();
  const add = (edge: DataFlowEdge) => {
    if (seen.has(edge.id)) return;
    seen.add(edge.id);
    result.push(edge);
  };

  for (const call of callSites) {
    if (call.kind !== 'jsx' || call.status !== 'resolved' || call.aiGuessed || !call.sourceFunctionId || !call.targetId) continue;
    const source = functions.get(call.sourceFunctionId);
    const target = functions.get(call.targetId);
    if (!isComponent(source) || !isComponent(target) || source.id === target.id) continue;
    const confidence = call.possible ? 'possible' as const : 'confirmed' as const;
    const renderNode = findRenderNode(source.renderTree, call);
    const properties = [...(call.attributes ?? [])];
    const children = childrenAttribute(renderNode);
    if (children && !properties.some((property) => property.name === 'children')) properties.push(children);
    if (properties.length > 0) {
      add({
        id: `props::${call.id}`,
        sourceId: source.id,
        targetId: target.id,
        sourceName: source.name,
        targetName: target.name,
        tag: call.raw,
        kind: 'props',
        properties,
        confidence,
        condition: call.condition,
        line: call.line,
        origin: 'static'
      });
    }
    if (target.renderTree || (target.component?.returns.length ?? 0) > 0) {
      const returnPossible = Boolean(target.renderTree?.possible) || (target.component?.returns.some((item) => item.possible) ?? false);
      add({
        id: `return::${call.id}`,
        sourceId: target.id,
        targetId: source.id,
        sourceName: target.name,
        targetName: source.name,
        tag: call.raw,
        kind: 'return',
        properties: [],
        confidence: confidence === 'possible' || returnPossible ? 'possible' : 'confirmed',
        condition: call.condition,
        line: target.startLine,
        origin: 'static'
      });
    }
    for (const attribute of call.attributes ?? []) {
      if (!callbackHandler(attribute)) continue;
      add({
        id: `emit::${call.id}::${attribute.name}`,
        sourceId: target.id,
        targetId: source.id,
        sourceName: target.name,
        targetName: source.name,
        tag: call.raw,
        kind: 'emit',
        properties: [attribute],
        confidence: 'possible',
        condition: call.condition,
        line: attribute.line,
        origin: 'static'
      });
    }
  }
  return result;
}
