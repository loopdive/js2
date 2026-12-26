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

/**
 * (#8718) The global object's keys the startup source `source` of the goal `goal` declares, in creation order; `stored`:
 * the names whose binding is the property. A name the realm has already keeps its place among the realm's: a `var`
 * leaves its property as it is (CreateGlobalVarBinding), a function makes it enumerable (CreateGlobalFunctionBinding).
 * (#8373) A realm library's name is no declared key: the library defines the property, so the storage answers for it.
 * (#9218) The function of the realm code is the compiler's, no key.
 */
function declaredGlobalKeys(
  source: ts.SourceFile,
  goal: ReturnType<SourceGoalPlan>,
  stored: ReadonlySet<string> | undefined,
  libraryNames: readonly string[],
): readonly DeclaredGlobalKey[] {
  if (goal === "module") return [];
  const { names, functions, exact } = scriptGlobalDeclarations(source);
  const known = goal === "script" && exact;
  return [
    ...names.filter((name) => realmOwnsGlobal(name) && functions.has(name)),
    ...names.filter((name) => !realmOwnsGlobal(name) && !libraryNames.includes(name) && name !== REALM_CODE),
  ].map((name) => ({ name, state: !known ? "undetermined" : stored?.has(name) ? "stored" : "declared" }));
}

/** (#8551) Whether every key the Script `source` declares is known, and none is the realm's. */
export function leavesRealmGlobals(source: ts.SourceFile): boolean {
  const { names, exact } = scriptGlobalDeclarations(source);
  return exact && !names.some(realmOwnsGlobal);
}

/**
 * What the plan of one of the `startupSources` says of the global object's keys; `vars`: the program's stored ones,
 * `names`: (#8679) the built-ins the object stores; `enumerated`: (#9603) whether the program lists the object's
 * enumerable keys.
 */
export const globalKeyPlans =
  (
    startupSources: readonly ts.SourceFile[],
    goalOf: SourceGoalPlan,
    vars: ReturnType<typeof scriptVarProperties> | undefined,
    { stored, live, unseeded, pinned }: GlobalNamesByKey & DetachedGlobalFunctions,
    enumerated: boolean,
  ) =>
  (
    source: ts.SourceFile,
    receiverMayEscape: boolean,
  ):
    | (Pick<IrModuleInitPlan, "globalKeys" | "globalNames" | "enumeratesGlobalObject"> & {
        readonly readsUnstoredGlobalKey: boolean;
      })
    | undefined => {
    if (!startupSources.includes(source)) return undefined;
    const first = source === ownSources(startupSources)[0];
    return {
      globalKeys: declaredGlobalKeys(source, goalOf(source), vars?.names, libraryGlobals(startupSources)),
      readsUnstoredGlobalKey: isLibrarySource(source) || vars?.readsUnstoredKey(receiverMayEscape) === true,
      ...(stored.size + unseeded.length + pinned.length > 0 && first
        ? {
            globalNames: Object.freeze({
              stored: Object.freeze([...stored]),
              live: Object.freeze([...live]),
              unseeded: Object.freeze([...unseeded]),
              pinned: Object.freeze([...pinned]),
            }),
          }
        : {}),
      ...(enumerated && first ? { enumeratesGlobalObject: true as const } : {}),
    };
  };
