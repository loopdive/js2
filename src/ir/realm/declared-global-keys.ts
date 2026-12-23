// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../../ts-api.js";
import type { DeclaredGlobalKey } from "../../shared/contracts/provided-global-name.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import type { SourceGoalPlan } from "../functions/this-binding.js";
import { realmOwnsGlobal } from "../program/builtin-prototype-keys.js";
import type { IrModuleInitPlan } from "../program/startup.js";
import type { scriptVarProperties } from "./script-var-properties.js";

/**
 * (#8718) The global object's keys the startup source `source` of the goal `goal` declares, in creation order; `stored`:
 * the names whose binding is the property. A name the realm has already keeps its place among the realm's: a `var`
 * leaves its property as it is (CreateGlobalVarBinding), a function makes it enumerable (CreateGlobalFunctionBinding).
 */
function declaredGlobalKeys(
  source: ts.SourceFile,
  goal: ReturnType<SourceGoalPlan>,
  stored: ReadonlySet<string> | undefined,
): readonly DeclaredGlobalKey[] {
  if (goal === "module") return [];
  const { names, functions, exact } = scriptGlobalDeclarations(source);
  const known = goal === "script" && exact;
  return [
    ...names.filter((name) => realmOwnsGlobal(name) && functions.has(name)),
    ...names.filter((name) => !realmOwnsGlobal(name)),
  ].map((name) => ({ name, state: !known ? "undetermined" : stored?.has(name) ? "stored" : "declared" }));
}

/** (#8551) Whether every key the Script `source` declares is known, and none is the realm's. */
export function leavesRealmGlobals(source: ts.SourceFile): boolean {
  const { names, exact } = scriptGlobalDeclarations(source);
  return exact && !names.some(realmOwnsGlobal);
}

/** What the plan of one of the `startupSources` says of the global object's keys; `vars`: the program's stored ones. */
export const globalKeyPlans =
  (
    startupSources: readonly ts.SourceFile[],
    goalOf: SourceGoalPlan,
    vars: ReturnType<typeof scriptVarProperties> | undefined,
  ) =>
  (
    source: ts.SourceFile,
    receiverMayEscape: boolean,
  ): { readonly globalKeys: IrModuleInitPlan["globalKeys"]; readonly readsUnstoredGlobalKey: boolean } | undefined =>
    startupSources.includes(source)
      ? {
          globalKeys: declaredGlobalKeys(source, goalOf(source), vars?.names),
          readsUnstoredGlobalKey: vars?.readsUnstoredKey(receiverMayEscape) === true,
        }
      : undefined;
