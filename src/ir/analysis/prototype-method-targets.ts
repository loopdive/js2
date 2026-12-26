// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { joinMethodCandidates } from "../../shared/contracts/method-candidates.js";
import { ts } from "../../ts-api.js";

/** A call tests its candidates one after the other. With more of them the dispatcher is as good. */
const MOST_CANDIDATES = 5;

interface Method {
  readonly owner: string;
  readonly id: string;
}

const sources = new WeakMap<ts.SourceFile, WeakMap<ts.Node, string>>();

/** Source hints select a candidate. Only the identity of the actual closure can authorize its direct entry. */
export function prototypeMethodCandidate(node: ts.Node): string | undefined {
  if (node.pos < 0 || !node.parent) return;
  const source = node.getSourceFile();
  let selected = sources.get(source);
  if (!selected) {
    selected = collect(source);
    sources.set(source, selected);
  }
  return selected.get(node);
}

function collect(source: ts.SourceFile): WeakMap<ts.Node, string> {
  const aliases = new Map<string, string>();
  const expressions = new Map<ts.FunctionExpression, Method>();
  const byKey = new Map<string, Method[]>();
  const result = new WeakMap<ts.Node, string>();
  function prototype(expr: ts.Expression): string | undefined {
    if (ts.isPropertyAccessExpression(expr) && expr.name.text === "prototype" && ts.isIdentifier(expr.expression))
      return expr.expression.text;
    return ts.isIdentifier(expr) ? aliases.get(expr.text) : undefined;
  }
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) {
        const owner = d.initializer && prototype(d.initializer);
        if (owner && ts.isIdentifier(d.name)) aliases.set(d.name.text, owner);
      }
    }
    if (!ts.isExpressionStatement(statement)) continue;
    const set = statement.expression;
    if (
      !ts.isBinaryExpression(set) ||
      set.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(set.left) ||
      !ts.isFunctionExpression(set.right)
    )
      continue;
    const owner = prototype(set.left.expression);
    if (!owner) continue;
    const key = set.left.name.text;
    const list = byKey.get(key) ?? [];
    // (#9663) Without its place in the file, which every edit before it moves.
    const method = { owner, id: `${source.fileName}:${owner}.${key}#${list.length}` };
    expressions.set(set.right, method);
    list.push(method);
    byKey.set(key, list);
  }
  if (!expressions.size) return result;
  const used = new Set<Method>();
  function visit(n: ts.Node, method?: Method): void {
    if (ts.isFunctionExpression(n)) method = expressions.get(n);
    else if (ts.isFunctionLike(n) && !ts.isArrowFunction(n)) method = undefined;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const access = n.expression;
      const candidates = byKey.get(access.name.text);
      if (candidates) {
        const own =
          method && access.expression.kind === ts.SyntaxKind.ThisKeyword
            ? candidates.filter((row) => row.owner === method.owner)
            : [];
        const list = own.length ? own : candidates;
        if (list.length <= MOST_CANDIDATES) {
          result.set(access, joinMethodCandidates(list.map((row) => row.id)));
          for (const row of list) used.add(row);
        }
      }
    }
    ts.forEachChild(n, (child) => visit(child, method));
  }
  visit(source);
  for (const [fn, row] of expressions) if (used.has(row)) result.set(fn, row.id);
  return result;
}
