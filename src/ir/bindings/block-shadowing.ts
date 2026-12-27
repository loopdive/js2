// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8952) A lexical declaration of a block, a case block, a function body or a `for` head hides the outer binding of
 * its name from the scope's entry on. Code that may use the name before the declaration ran finds the checked cell that
 * the entry makes for it (`functions/entry-lexical-cells.ts`). Where there is no such cell the name is not in scope, and
 * the unit is refused: it never reads the outer binding.
 */
import { hasDynamicScope } from "../../shared/binding-writes.js";
import type { CaptureCellContext, LaneContext } from "../functions/closure-captures.js";
import { bindEntryLexicals } from "../functions/entry-lexical-cells.js";
import { type LexicalList, lexicalNames } from "../functions/entry-lexicals.js";
import { onPreparedDynamicLane } from "../functions/function-object-lowering.js";
import { collectMutatedLetNames } from "../functions/function-hoisting.js";
import type { ScopeBinding } from "../from-ast.js";

interface ShadowingContext {
  readonly resolver?: Parameters<typeof onPreparedDynamicLane>[0] & Parameters<typeof collectMutatedLetNames>[2];
  readonly scope: Map<string, ScopeBinding>;
  readonly moduleBindings?: ReadonlyMap<string, unknown>;
  readonly mutatedLets: ReadonlySet<string>;
  readonly objectEnvironment?: unknown;
}

/** The names `scope` declares lexically, where its code names bindings by identifiers alone. */
function shadowingNames(scope: LexicalList, cx: ShadowingContext): readonly string[] {
  if (!onPreparedDynamicLane(cx.resolver) || cx.objectEnvironment || hasDynamicScope(scope)) return [];
  return lexicalNames(scope).map(({ name }) => name.text);
}

/**
 * Drops the outer bindings of the names `scope` declares: the local ones from `cx.scope` itself, which is the scope's
 * own copy, the module ones (`<module-init>` only) and what is known of writes to the outer ones from the context it
 * answers.
 */
function hideShadowed<C extends ShadowingContext>(scope: LexicalList, cx: C): C {
  const names = shadowingNames(scope, cx);
  for (const name of names) cx.scope.delete(name);
  const hidesModuleBinding = names.some((name) => cx.moduleBindings?.has(name));
  const hidesMutated = names.some((name) => cx.mutatedLets.has(name));
  if (!hidesModuleBinding && !hidesMutated) return cx;
  const moduleBindings = new Map(cx.moduleBindings);
  for (const name of names) moduleBindings.delete(name);
  return {
    ...cx,
    ...(hidesModuleBinding ? { moduleBindings } : {}),
    ...(hidesMutated ? { mutatedLets: collectMutatedLetNames(scope, true, cx.resolver) } : {}),
  };
}

/** The entry of `scope`: `cx` for its code, without what its lexical names hide and with the cells made at entry. */
export function enterLexicalScope<C extends ShadowingContext & CaptureCellContext & LaneContext>(
  scope: LexicalList,
  cx: C,
): C {
  const own = hideShadowed(scope, cx);
  bindEntryLexicals(scope, own);
  return own;
}
