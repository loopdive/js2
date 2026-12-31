// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8855) The sources whose initializer has work that no statement of theirs asks for: it makes the function objects of
 * the source's declarations that are read as values, installs the realm's built-in caller, (#9262) freezes the built-ins,
 * or (#9123) owns the homes of the source's template objects. A source without top-level code owns an initializer only
 * for that work. The program's facts are read with an initializer in each such source, because they say which of them has
 * the work; the others then lose theirs.
 */
import type { ts } from "../../ts-api.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import { createsFunctionObjects, type ProgramDynamicContracts } from "../dynamic/source-dynamic-contracts.js";
import type { BuildIrUnitInventoryOptions } from "../identity.js";
import { sourceOwnsModuleInitUnit } from "../modules/module-init.js";
import { moduleRequests } from "../../shared/module-requests.js";
import { classesEvaluatedAlone } from "../classes/class-binding-reads.js";
import type { programLiteralDynamicCode } from "../eval/literal-dynamic-code.js";
import type { DynamicImports } from "../modules/dynamic-imports.js";
import type { IrProgramSourceInput } from "./program-source.js";
import { ownSources, sourcesOfLibraries } from "../realm-library/program-parts.js";

type EvaluatedClass = BuildIrUnitInventoryOptions["evaluatedClass"];

/** Inventory options that say which sources own an initializer without code. */
type StartupInventoryOptions = BuildIrUnitInventoryOptions &
  Required<Pick<BuildIrUnitInventoryOptions, "initializedWithoutCode">>;

/** Whether `source` owns an initializer for code of its own: a statement, or a class that must be evaluated. */
const runsCode = (source: ts.SourceFile, evaluatedClass: EvaluatedClass): boolean =>
  sourceOwnsModuleInitUnit(source) || evaluatedClass?.(source) !== undefined;

/**
 * The startup sources without top-level code, where the target can run a prologue: it has function objects, and the
 * probe for `undefined` that the built-in caller's algorithms use. Elsewhere such a source has no initializer.
 */
const sourcesWithoutCode = (
  policy: RuntimeManifestPolicy,
  startupSources: readonly ts.SourceFile[],
  evaluatedClass: EvaluatedClass,
): ReadonlySet<ts.SourceFile> =>
  new Set(
    createsFunctionObjects(policy) && policy.externIsUndefined?.probe === "native"
      ? startupSources.filter((source) => !runsCode(source, evaluatedClass))
      : [],
  );

/**
 * The input's inventory options for its own entry and checker; (#7363 A3) each dynamic-code source after its site; (#8855)
 * an initializer in each startup source without code but the `uninitialized` ones.
 */
export function sourceInventoryOptions(
  input: IrProgramSourceInput,
  { sources, dependencies }: ReturnType<typeof programLiteralDynamicCode>,
  { importable }: DynamicImports,
  uninitialized: ReadonlySet<ts.SourceFile>,
): StartupInventoryOptions {
  const evaluatedClass = createsFunctionObjects(input.policy) ? classesEvaluatedAlone(input) : undefined;
  return {
    ...input.inventoryOptions,
    requestsModule: moduleRequests(input.checker),
    importable,
    entrySource: input.entrySource,
    checker: input.checker,
    classValues: createsFunctionObjects(input.policy),
    initializedWithoutCode: sourcesWithoutCode(
      input.policy,
      input.sourceFiles.filter((file) => ![sources, importable, uninitialized].some((having) => having.has(file))),
      evaluatedClass,
    ),
    evaluatedClass,
    resolvedDependencies: new Map([...(input.inventoryOptions?.resolvedDependencies ?? []), ...dependencies]),
    startupSources: sourcesOfLibraries(input.sourceFiles),
  };
}

type Homes = Pick<ProgramDynamicContracts, "declarationValues" | "homeSites">;

function homeSources(contracts: Homes, initializedWithoutCode: ReadonlySet<ts.SourceFile>) {
  const sources = new Set(contracts.declarationValues.map((declaration) => declaration.getSourceFile()));
  // A site needs a home, but it asks for no prologue where the source already runs code.
  for (const site of contracts.homeSites)
    if (initializedWithoutCode.has(site.getSourceFile())) sources.add(site.getSourceFile());
  return sources;
}

/**
 * The caller and the freeze each run in a source with code or in the entry. If the entry is
 * not among the provisional initializers, their fate depends only on the homes. Drop the idle
 * ones before computing whole-program facts for an inventory that will be discarded.
 */
export function idleInitializers(entry: ts.SourceFile, { initializedWithoutCode }: StartupInventoryOptions) {
  if (!initializedWithoutCode.size || initializedWithoutCode.has(entry)) return undefined;
  return (homes: Homes) => {
    const kept = homeSources(homes, initializedWithoutCode);
    const sources = [...initializedWithoutCode].filter((source) => !kept.has(source));
    return sources.length ? { kind: "idle-initializers" as const, sources } : undefined;
  };
}

/**
 * The sources whose initializer has a prologue, and the `idle` ones, which own an initializer without code or prologue.
 * The first initializer installs the program's built-in caller, so one must exist: that of the first of `startupSources`,
 * in evaluation order, that runs code, else the entry's. (#9262) The same rule among the program's own sources says which one
 * freezes the built-ins.
 */
export function startupPrologues(
  contracts: Pick<ProgramDynamicContracts, "declarationValues" | "homeSites" | "resolver">,
  startupSources: readonly ts.SourceFile[],
  { entrySource, freezesBuiltIns }: { readonly entrySource: ts.SourceFile; readonly freezesBuiltIns?: boolean },
  { evaluatedClass, initializedWithoutCode }: StartupInventoryOptions,
): { readonly sources: ReadonlySet<ts.SourceFile>; readonly idle: readonly ts.SourceFile[] } {
  const sources = homeSources(contracts, initializedWithoutCode);
  const firstOf = (candidates: readonly ts.SourceFile[]): ts.SourceFile =>
    candidates.find((source) => runsCode(source, evaluatedClass)) ?? entrySource;
  if (contracts.resolver.realmBuiltinCaller?.() === true) sources.add(firstOf(startupSources));
  if (freezesBuiltIns) sources.add(firstOf(ownSources(startupSources)));
  return { sources, idle: [...initializedWithoutCode].filter((source) => !sources.has(source)) };
}
