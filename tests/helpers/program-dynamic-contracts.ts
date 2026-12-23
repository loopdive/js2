// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The dynamic contracts of checked sources on their own, asked for as `program-source.ts` does.
import { AllocSiteRegistry } from "../../src/ir/analysis/alloc-registry.js";
import { programDynamicContracts } from "../../src/ir/dynamic/source-dynamic-contracts.js";
import { buildIrUnitInventory } from "../../src/ir/identity.js";
import { createModuleExports } from "../../src/ir/modules/module-export-resolution.js";
import { buildIrPlanningIdentityContext } from "../../src/ir/planning-identity.js";
import type { ts } from "../../src/ts-api.js";

/** The contracts of `files`, all of them started, the first as the entry. */
export function dynamicContractsOf(
  checker: ts.TypeChecker,
  policy: Parameters<typeof programDynamicContracts>[0]["policy"],
  files: readonly ts.SourceFile[],
) {
  const entry = files[0]!;
  const identity = buildIrPlanningIdentityContext(buildIrUnitInventory(files, { entrySource: entry, checker }));
  return programDynamicContracts({ checker, policy }, files, new AllocSiteRegistry(), files, {
    numberFormatOwner: identity.sourceIdBySourceFile.get(entry)!,
    identity,
    moduleExports: createModuleExports(checker, files),
  });
}
