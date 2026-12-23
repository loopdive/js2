// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../../ts-api.js";
import type { DeclaredGlobalKey } from "../../shared/contracts/provided-global-name.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import type { SourceGoalPlan } from "../functions/this-binding.js";
import { STANDALONE_GLOBAL_NAMES } from "../program/builtin-prototype-keys.js";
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
  const ofRealm = (name: string): boolean => STANDALONE_GLOBAL_NAMES.includes(name);
  return [
    ...names.filter((name) => ofRealm(name) && functions.has(name)),
    ...names.filter((name) => !ofRealm(name)),
  ].map((name) => ({ name, state: !known ? "undetermined" : stored?.has(name) ? "stored" : "declared" }));
}

/** What the plan of the startup source `source` says of the global object's keys; `vars`: the program's stored ones. */
export const globalKeyPlan = (
  source: ts.SourceFile,
  goal: ReturnType<SourceGoalPlan>,
  vars: ReturnType<typeof scriptVarProperties> | undefined,
  receiverMayEscape: boolean,
): { readonly globalKeys: IrModuleInitPlan["globalKeys"]; readonly readsUnstoredGlobalKey: boolean } => ({
  globalKeys: declaredGlobalKeys(source, goal, vars?.names),
  readsUnstoredGlobalKey: vars?.readsUnstoredKey(receiverMayEscape) === true,
});
