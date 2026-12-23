// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { IrUnsupportedError } from "../outcomes.js";
import type { TypeOracle } from "../../checker/oracle.js";
import { isNonReferenceName, isLexicalBindingWrite, outermostParenthesized } from "../../shared/binding-writes.js";
import { referencesNamed } from "../dynamic/dynamic-home-uses.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import { bindingDeclarationList } from "./binding-pattern-plan.js";

interface Resolution {
  readonly checker?: ts.TypeChecker;
  readonly oracle?: TypeOracle;
}

// The head environment used to evaluate the RHS is never initialized, even
// when a closure created there reads it after the loop has finished.
export function readsForOfTdz(id: ts.Identifier, cx: Resolution): boolean {
  if (!id.parent) return false;
  const parent = outermostParenthesized(id).parent;
  if (
    !parent ||
    !(
      ts.isForOfStatement(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isTypeOfExpression(parent) ||
      ts.isReturnStatement(parent) ||
      ts.isArrowFunction(parent)
    )
  )
    return false;
  const oracle = cx.oracle ?? (cx.checker ? checkerOracleOf(cx.checker) : undefined);
  const decl = oracle?.valueDeclarationOf(id);
  if (!decl || !(ts.isVariableDeclaration(decl) || ts.isBindingElement(decl))) return false;
  const list = bindingDeclarationList(decl);
  if (!list || !(list.flags & ts.NodeFlags.BlockScoped)) return false;
  const loop = list.parent;
  if (!ts.isForOfStatement(loop) || loop.awaitModifier || loop.initializer !== list) return false;
  for (let n: ts.Node = id; n && n !== loop; n = n.parent) {
    if (ts.isWithStatement(n)) return false;
    if (n === loop.expression) return true;
  }
  return false;
}

// Keep the existing binding path untouched unless we need to shadow a
// local or admit a previously refused reference in the iterable.
export function forOfShadowNames(
  head: ts.BindingName,
  rhs: ts.Expression,
  names: readonly ts.Identifier[],
  cx: Resolution & { readonly scope: ReadonlyMap<string, unknown>; readonly funcName: string },
): readonly ts.Identifier[] {
  let readsHead = false;
  for (const name of names) {
    const refs = ts.isIdentifier(rhs) ? (rhs.text === name.text ? [rhs] : []) : referencesNamed(name, rhs);
    for (const id of refs) {
      if (isNonReferenceName(id)) continue;
      if (isLexicalBindingWrite(id) || !readsForOfTdz(id, cx))
        throw new IrUnsupportedError(
          "body-shape-rejected",
          "build",
          `ir/from-ast: for-of over a dynamic value with an iterable that reads the head name in ${cx.funcName}`,
        );
      readsHead = true;
    }
  }
  if (ts.isIdentifier(head) || (!readsHead && !names.some((id) => cx.scope.has(id.text)))) return [];
  if (!ts.isArrayBindingPattern(head) || !orderedDefaults(head, names))
    throw new IrUnsupportedError("body-shape-rejected", "build", "for-of default may observe an uninitialized binding");
  return names;
}

function orderedDefaults(head: ts.ArrayBindingPattern, names: readonly ts.Identifier[]): boolean {
  const pending = new Set(names.map((id) => id.text));
  if (pending.size !== names.length) return false;
  for (const element of head.elements) {
    if (ts.isOmittedExpression(element)) continue;
    if (!ts.isIdentifier(element.name)) return false;
    if (element.initializer && containsPendingRead(element.initializer, pending)) return false;
    pending.delete(element.name.text);
  }
  return true;
}

function containsPendingRead(node: ts.Node, pending: ReadonlySet<string>): boolean {
  if (isDirectEvalCall(node)) return true;
  if (ts.isIdentifier(node)) return pending.has(node.text) && !isNonReferenceName(node);
  return !!ts.forEachChild(node, (child) => containsPendingRead(child, pending) || undefined);
}
