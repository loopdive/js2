// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { hidesNameByBlockFunction } from "../../shared/annexb-block-functions.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { isInside } from "../analysis/loop-shape.js";
import { IrUnsupportedError } from "../outcomes.js";
import type { TypeOracle } from "../../checker/oracle.js";
import { isNonReferenceName, isLexicalBindingWrite } from "../../shared/binding-writes.js";
import { referencesNamed } from "../dynamic/dynamic-home-uses.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import { readsPendingName } from "./binding-evaluation-order.js";
import { bindingDeclarationList } from "./binding-pattern-plan.js";

interface Resolution {
  readonly checker?: ts.TypeChecker;
  readonly oracle?: TypeOracle;
}

// A for-in or for-of evaluates its right-hand side in an environment of its own, where the head's `let` or `const`
// names are never initialized, even when a closure created there reads one after the loop has finished.
export function readsForHeadTdz(id: ts.Identifier, cx: Resolution): boolean {
  return !!id.parent && !isLexicalBindingWrite(id) && namesForHeadTdz(id, cx);
}

const declarationOf = (id: ts.Identifier, { oracle, checker }: Resolution): ts.Declaration | undefined =>
  (oracle ?? (checker ? checkerOracleOf(checker) : undefined))?.valueDeclarationOf(id);

/** Whether `id`, in the right-hand side of a loop, names a `let` or `const` its head declares. */
function namesForHeadTdz(id: ts.Identifier, cx: Resolution): boolean {
  const decl = declarationOf(id, cx);
  if (!decl || !(ts.isVariableDeclaration(decl) || ts.isBindingElement(decl))) return false;
  const list = bindingDeclarationList(decl);
  if (!list || !(list.flags & ts.NodeFlags.BlockScoped)) return false;
  const loop = list.parent;
  if (!(ts.isForInStatement(loop) || (ts.isForOfStatement(loop) && !loop.awaitModifier))) return false;
  if (loop.initializer !== list) return false;
  for (let n: ts.Node = id; n && n !== loop; n = n.parent) {
    if (ts.isWithStatement(n)) return false;
    if (n === loop.expression) return true;
  }
  return false;
}

/** Whether `id` names a binding of a scope inside `rhs`, which hides the name around it. */
function isDeclaredIn(rhs: ts.Expression, id: ts.Identifier, cx: Resolution): boolean {
  const declaration = declarationOf(id, cx);
  return declaration !== undefined && isInside(declaration, rhs);
}

function refuseHeadName(funcName: string): never {
  throw new IrUnsupportedError(
    "body-shape-rejected",
    "build",
    `ir/from-ast: the right-hand side of a loop uses the name its head declares in ${funcName}`,
  );
}

/** Refuses a write of `id` in the right-hand side of the loop whose head declares it. */
export function refuseForHeadWrite(id: ts.Identifier, cx: Resolution & { readonly funcName: string }): void {
  if (namesForHeadTdz(id, cx)) refuseHeadName(cx.funcName);
}

// The names of the head that hide a binding of the scope around the loop, which its body must no longer see, or all of
// them where the right-hand side reads one.
export function forHeadShadowNames(
  head: ts.BindingName,
  rhs: ts.Expression,
  names: readonly ts.Identifier[],
  cx: Resolution & { readonly scope: ReadonlyMap<string, unknown>; readonly funcName: string },
): readonly ts.Identifier[] {
  let readsHead = false;
  for (const name of names) {
    const refs = ts.isIdentifier(rhs) ? (rhs.text === name.text ? [rhs] : []) : referencesNamed(name, rhs);
    const reads = refs.filter((id) => !isNonReferenceName(id) && !isDeclaredIn(rhs, id, cx));
    if (reads.length === 0) continue;
    // The oracle takes a read of the `var` that a block's function makes for one of the head's name.
    if (hidesNameByBlockFunction(rhs, (text) => text === name.text) || reads.some((id) => !readsForHeadTdz(id, cx)))
      refuseHeadName(cx.funcName);
    readsHead = true;
  }
  if (!readsHead && !names.some((id) => cx.scope.has(id.text))) return [];
  if (!ts.isIdentifier(head) && !orderedDefaults(head, names))
    throw new IrUnsupportedError(
      "body-shape-rejected",
      "build",
      "loop head default may observe an uninitialized binding",
    );
  return names;
}

/** Whether no expression inside `head` reads one of its `names` before the pattern has bound that name. */
function orderedDefaults(head: ts.BindingPattern, names: readonly ts.Identifier[]): boolean {
  const pending = new Set(names.map((id) => id.text));
  return pending.size === names.length && !holdsDirectEval(head) && !readsPendingName(head, undefined, pending);
}

const holdsDirectEval = (node: ts.Node): boolean =>
  isDirectEvalCall(node) || (ts.forEachChild(node, (child) => holdsDirectEval(child) || undefined) ?? false);
