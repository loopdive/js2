// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../../ts-api.js";
import type { DeclaredGlobalKey } from "../../shared/contracts/provided-global-name.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import type { SourceGoalPlan } from "../functions/this-binding.js";
import { realmOwnsGlobal } from "../program/builtin-prototype-keys.js";
import { REALM_CODE } from "../program/dynamic-realm-code.js";
import type { IrModuleInitPlan } from "../program/startup.js";
import { isLibrarySource, libraryGlobals, ownSources } from "../realm-library/program-parts.js";
import type { GlobalNamesByKey } from "./builtin-global-binding.js";
import type { DetachedGlobalFunctions } from "./global-function-values.js";
import type { scriptVarProperties } from "./script-var-properties.js";

type GlobalVars = ReturnType<typeof scriptVarProperties>;

/**
 * (#8718) The global object's keys the startup source `source` of the goal `goal` declares, in creation order; `stored`:
 * the names whose binding is the property, `fixed`: (#9787) the functions no code writes. A name the realm has already
 * keeps its place among the realm's: a `var` leaves its property as it is (CreateGlobalVarBinding), a function makes it
 * enumerable (CreateGlobalFunctionBinding).
 * (#8373) A realm library's name is no declared key: the library defines the property, so the storage answers for it.
 * (#9218) The function of the realm code is the compiler's, no key.
 */
function declaredGlobalKeys(
  source: ts.SourceFile,
  goal: ReturnType<SourceGoalPlan>,
  { names: stored, fixedFunctions: fixed }: Partial<Pick<GlobalVars, "names" | "fixedFunctions">>,
  libraryNames: readonly string[],
): readonly DeclaredGlobalKey[] {
  if (goal === "module") return [];
  const { names, functions, exact } = scriptGlobalDeclarations(source);
  const known = goal === "script" && exact;
  return [
    ...names.filter((name) => realmOwnsGlobal(name) && functions.has(name)),
    ...names.filter((name) => !realmOwnsGlobal(name) && !libraryNames.includes(name) && name !== REALM_CODE),
  ].map((name) => ({
    name,
    state: !known ? "undetermined" : stored?.has(name) ? "stored" : fixed?.has(name) ? "fixed" : "declared",
  }));
}

/** (#8551) Whether every key the Script `source` declares is known, and none is the realm's. */
export function leavesRealmGlobals(source: ts.SourceFile): boolean {
  const { names, exact } = scriptGlobalDeclarations(source);
  return exact && !names.some(realmOwnsGlobal);
}

/**
 * What the plan of one of the `startupSources` says of the global object's keys; `vars`: the program's stored ones,
 * `names`: (#8679) the built-ins the object stores.
 */
export function globalKeyPlans(
  startupSources: readonly ts.SourceFile[],
  goalOf: SourceGoalPlan,
  vars: GlobalVars | undefined,
  { stored, live, unseeded, pinned }: GlobalNamesByKey & DetachedGlobalFunctions,
  /** (#9812) A write or `delete` names a global function, so that its property may be gone when its name is read. */
  replacesFunctions: boolean,
) {
  const startup = new Set(startupSources);
  const names = libraryGlobals(startupSources);
  const first = ownSources(startupSources)[0];
  return (
    source: ts.SourceFile,
    receiverMayEscape: boolean,
  ):
    | (Pick<IrModuleInitPlan, "globalKeys" | "globalNames"> & {
        readonly readsUnstoredGlobalKey: boolean;
      })
    | undefined =>
    startup.has(source)
      ? {
          globalKeys: declaredGlobalKeys(source, goalOf(source), vars ?? {}, names),
          readsUnstoredGlobalKey:
            isLibrarySource(source) || replacesFunctions || vars?.readsUnstoredKey(receiverMayEscape) === true,
          ...(stored.size + unseeded.length + pinned.length > 0 && source === first
            ? {
                globalNames: Object.freeze({
                  stored: Object.freeze([...stored]),
                  live: Object.freeze([...live]),
                  unseeded: Object.freeze([...unseeded]),
                  pinned: Object.freeze([...pinned]),
                }),
              }
            : {}),
        }
      : undefined;
}
