// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrBindingId } from "./ir-identity.js";
import { rowsByKey } from "./rows-by-key.js";

/** What the index reads of a `PreparedIrAbiEntry`. */
interface AbiEntry {
  readonly plan: { readonly id: IrBindingId; readonly structuralReferenceKey?: string };
  readonly contract: { readonly kind: string };
}
export interface AbiEntryIndex<Entry extends AbiEntry> {
  readonly byId: ReadonlyMap<IrBindingId, Entry>;
  /** The callable entries each structural reference key names. */
  readonly callables: ReadonlyMap<string, readonly Entry[]>;
}

const indices = new WeakMap<readonly AbiEntry[], AbiEntryIndex<AbiEntry>>();

/** (#8962) The lookups of a program's ABI `entries`, built once for a sealed program: its frames, calls and setups ask. */
export function abiEntryIndex<Entry extends AbiEntry>(entries: readonly Entry[]): AbiEntryIndex<Entry> {
  const known = indices.get(entries);
  if (known) return known as AbiEntryIndex<Entry>;
  const byId = new Map<IrBindingId, Entry>();
  for (const entry of entries) byId.set(entry.plan.id, entry);
  // Only frame planning needs all candidates of a structural key. On an open
  // list both lookups must describe the same instant, even after a later edit.
  const collect = () =>
    rowsByKey(entries, ({ plan, contract }) =>
      contract.kind === "callable" ? plan.structuralReferenceKey : undefined,
    );
  if (!Object.isFrozen(entries)) return { byId, callables: collect() };

  let callables: AbiEntryIndex<Entry>["callables"] | undefined;
  const index = {
    byId,
    get callables() {
      return (callables ??= collect());
    },
  };
  indices.set(entries, index);
  return index;
}
