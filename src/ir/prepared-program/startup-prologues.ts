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
import { ownSources } from "../realm-library/program-parts.js";

type EvaluatedClass = BuildIrUnitInventoryOptions["evaluatedClass"];

/** Inventory options that say which sources own an initializer without code. */
export type StartupInventoryOptions = BuildIrUnitInventoryOptions &
  Required<Pick<BuildIrUnitInventoryOptions, "initializedWithoutCode">>;

/** Whether `source` owns an initializer for code of its own: a statement, or a class that must be evaluated. */
const runsCode = (source: ts.SourceFile, evaluatedClass: EvaluatedClass): boolean =>
  sourceOwnsModuleInitUnit(source) || evaluatedClass?.(source) !== undefined;

/**
 * The startup sources without top-level code, where the target can run a prologue: it has function objects, and the
 * probe for `undefined` that the built-in caller's algorithms use. Elsewhere such a source has no initializer.
 */
export const sourcesWithoutCode = (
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
 * The sources whose initializer has a prologue, and the `idle` ones, which own an initializer without code or prologue.
 * The first initializer installs the program's built-in caller, so one must exist: that of the first of `startupSources`,
 * in evaluation order, that runs code, else the entry's. (#9262) The same rule among the program's own sources says which one
 * freezes the built-ins.
 */
export function startupPrologues(
  contracts: Pick<ProgramDynamicContracts, "declarationValues" | "templateSites" | "resolver">,
  startupSources: readonly ts.SourceFile[],
  { entrySource, freezesBuiltIns }: { readonly entrySource: ts.SourceFile; readonly freezesBuiltIns?: boolean },
  { evaluatedClass, initializedWithoutCode }: StartupInventoryOptions,
): { readonly sources: ReadonlySet<ts.SourceFile>; readonly idle: readonly ts.SourceFile[] } {
  const sources = new Set(contracts.declarationValues.map((declaration) => declaration.getSourceFile()));
  const firstOf = (candidates: readonly ts.SourceFile[]): ts.SourceFile =>
    candidates.find((source) => runsCode(source, evaluatedClass)) ?? entrySource;
  if (contracts.resolver.realmBuiltinCaller?.() === true) sources.add(firstOf(startupSources));
  if (freezesBuiltIns) sources.add(firstOf(ownSources(startupSources)));
  // The homes need an initializer that owns them, and no work of it: that of a source with code has no prologue for them.
  for (const site of contracts.templateSites)
    if (initializedWithoutCode.has(site.getSourceFile())) sources.add(site.getSourceFile());
  return { sources, idle: [...initializedWithoutCode].filter((source) => !sources.has(source)) };
}
