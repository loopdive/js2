// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8952) A lexical declaration of a block, a function body or a `for` head hides the outer binding of its name from
 * the scope's entry on. What names the binding before its declaration ran has the one its block's entry makes
 * (`functions/entry-lexical-cells.ts`); without that one, the name is not in scope and the unit is refused.
 */
import { ts } from "../../ts-api.js";
import { hasDynamicScope } from "../../shared/binding-writes.js";
import { lexicalListNames, lexicalNames } from "../functions/entry-lexicals.js";
import { onPreparedDynamicLane } from "../functions/function-object-lowering.js";
import type { ScopeBinding } from "../from-ast.js";

interface ShadowingContext {
  readonly resolver?: Parameters<typeof onPreparedDynamicLane>[0];
  readonly scope: Map<string, ScopeBinding>;
  readonly moduleBindings?: ReadonlyMap<string, unknown>;
  readonly objectEnvironment?: unknown;
}

/** The names `scope` declares lexically, where its code names bindings by identifiers alone. */
function shadowingNames(scope: ts.Block | ts.ForStatement, cx: ShadowingContext): readonly string[] {
  if (!onPreparedDynamicLane(cx.resolver) || cx.objectEnvironment || hasDynamicScope(scope)) return [];
  if (ts.isBlock(scope)) return lexicalNames(scope).map(({ name }) => name.text);
  const head = scope.initializer;
  return head && ts.isVariableDeclarationList(head) ? lexicalListNames(head).map(({ name }) => name.text) : [];
}

/** Drops the outer bindings, local and module ones, of the names `scope` declares from `cx`, whose `scope` it changes. */
export function hideShadowed<C extends ShadowingContext>(scope: ts.Block | ts.ForStatement, cx: C): C {
  const names = shadowingNames(scope, cx);
  for (const name of names) cx.scope.delete(name);
  if (!names.some((name) => cx.moduleBindings?.has(name))) return cx;
  const moduleBindings = new Map(cx.moduleBindings);
  for (const name of names) moduleBindings.delete(name);
  return { ...cx, moduleBindings };
}
