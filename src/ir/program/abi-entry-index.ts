// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrBindingId } from "../../shared/contracts/ir-identity.js";
import { rowsByKey } from "../../shared/contracts/rows-by-key.js";
import type { PreparedIrAbiEntry } from "./prepared-contracts.js";

export interface AbiEntryIndex {
  readonly byId: ReadonlyMap<IrBindingId, PreparedIrAbiEntry>;
  /** The callable entries each structural reference key names. */
  readonly callables: ReadonlyMap<string, readonly PreparedIrAbiEntry[]>;
}

const indices = new WeakMap<readonly PreparedIrAbiEntry[], AbiEntryIndex>();

/** (#8962) The lookups of a program's ABI `entries`, built once for a sealed program: its frames, calls and setups ask. */
export function abiEntryIndex(entries: readonly PreparedIrAbiEntry[]): AbiEntryIndex {
  const known = indices.get(entries);
  if (known) return known;
  const index = {
    byId: new Map(entries.map((entry) => [entry.plan.id, entry])),
    callables: rowsByKey(entries, ({ plan, contract }) =>
      contract.kind === "callable" ? plan.structuralReferenceKey : undefined,
    ),
  };
  // An open list can still change, and its planner must see that.
  if (Object.isFrozen(entries)) indices.set(entries, index);
  return index;
}
