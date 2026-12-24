// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { onPreparedDynamicLane } from "../functions/function-object-lowering.js";
import type { ScopeBinding } from "../from-ast.js";

// A child block owns a fresh binding from entry. Until the declaration has
// run, resolving the name to an outer slot would violate the temporal dead
// zone. A binding that such code or a function may name is left to the block's
// entry (`functions/entry-lexical-cells.ts`).
function canHide(statements: readonly ts.Statement[], d: ts.VariableDeclaration, name: string): boolean {
  const unsafe = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isWithStatement(node)) return true;
    if (ts.isIdentifier(node)) {
      if (node.text === "eval") return true;
      if (node.text === name && node !== d.name && node.pos < d.end) return true;
    }
    return ts.forEachChild(node, unsafe) === true;
  };
  return !statements.some(unsafe);
}

interface BlockContext {
  readonly resolver?: Parameters<typeof onPreparedDynamicLane>[0];
  readonly scope: Map<string, ScopeBinding>;
  readonly moduleBindings?: ReadonlyMap<string, unknown>;
  readonly objectEnvironment?: unknown;
}

/** Shadow both local and module storage. Restore the exact outer binding
 * before the caller joins flow facts from this block with other branches. */
export function lowerScopedBlock<C extends BlockContext>(
  statements: readonly ts.Statement[],
  cx: C,
  hoist: (s: readonly ts.Statement[], c: C) => void,
  body: (s: readonly ts.Statement[], c: C) => void,
): void {
  const hidden = new Map<string, ScopeBinding>();
  const block = statements[0]?.parent;
  if (
    onPreparedDynamicLane(cx.resolver) &&
    !cx.objectEnvironment &&
    block &&
    ts.isBlock(block) &&
    !ts.isCatchClause(block.parent)
  ) {
    for (const stmt of statements) {
      if (
        !ts.isVariableStatement(stmt) ||
        !(stmt.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) ||
        stmt.declarationList.flags & ts.NodeFlags.Using
      )
        continue;
      for (const d of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const name = d.name.text;
        const outer = cx.scope.get(name);
        if (outer && canHide(statements, d, name)) hidden.set(name, outer);
      }
    }
  }
  let local = cx;
  if (hidden.size) {
    const moduleBindings = cx.moduleBindings && new Map(cx.moduleBindings);
    for (const name of hidden.keys()) {
      cx.scope.delete(name);
      moduleBindings?.delete(name);
    }
    local = { ...cx, moduleBindings };
  }
  try {
    hoist(statements, local);
    body(statements, local);
  } finally {
    for (const [name, binding] of hidden) cx.scope.set(name, binding);
  }
}
