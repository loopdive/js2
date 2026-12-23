// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8855) The sources whose initializer has work that no statement of theirs asks for: it makes the function objects of
 * the source's declarations that are read as values, or installs the realm's built-in caller. A source without
 * top-level code owns an initializer only for that work. The program's facts are read with an initializer in each such
 * source, because they say which of them has the work; the others then lose theirs.
 */
import type { ts } from "../../ts-api.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import { createsFunctionObjects, type ProgramDynamicContracts } from "../dynamic/source-dynamic-contracts.js";
import { sourceOwnsModuleInitUnit } from "../modules/module-init.js";

/**
 * The startup sources without top-level code, where the target can run a prologue: it has function objects, and the
 * probe for `undefined` that the built-in caller's algorithms use. Elsewhere such a source has no initializer.
 */
export const sourcesWithoutCode = (
  policy: RuntimeManifestPolicy,
  startupSources: readonly ts.SourceFile[],
): ReadonlySet<ts.SourceFile> =>
  new Set(
    createsFunctionObjects(policy) && policy.externIsUndefined?.probe === "native"
      ? startupSources.filter((source) => !sourceOwnsModuleInitUnit(source))
      : [],
  );

/**
 * The startup sources, in evaluation order, whose initializer has a prologue. One initializer installs the built-in
 * caller for the program: the first one that runs code, else the entry's.
 */
export function sourcesWithPrologue(
  contracts: Pick<ProgramDynamicContracts, "declarationValues" | "resolver">,
  startupSources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
): ReadonlySet<ts.SourceFile> {
  const sources = new Set(contracts.declarationValues.map((declaration) => declaration.getSourceFile()));
  if (contracts.resolver.realmBuiltinCaller?.() === true)
    sources.add(startupSources.find(sourceOwnsModuleInitUnit) ?? entry);
  return sources;
}
