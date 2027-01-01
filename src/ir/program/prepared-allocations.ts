// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7354 Perf2) Every Prepared census (string demands, formatter support, ref cells, source closures) resolves
// allocation sites through the program's snapshot, and a compile runs these censuses dozens of times. Validating every
// row is a pure function of the snapshot, so it runs once per snapshot that can no longer change.
import { allocationSitesOf } from "../analysis/alloc-registry.js";
import type { AllocProvenanceLookup, AllocRegistrySnapshot } from "../analysis/contracts/allocations.js";
import { settledChecks } from "./settled-verdict.js";

export type PreparedAllocationSites = Pick<AllocProvenanceLookup, "resolve">;

const validated = settledChecks<AllocRegistrySnapshot, PreparedAllocationSites>();

export function preparedAllocationSites(snapshot: AllocRegistrySnapshot): PreparedAllocationSites {
  return validated.check(snapshot, () => allocationSitesOf(snapshot));
}
