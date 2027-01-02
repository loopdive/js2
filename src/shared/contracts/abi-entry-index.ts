// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrBindingId } from "./ir-identity.js";
import { lazily } from "../lazily.js";
import { rowsByKey } from "./rows-by-key.js";

interface AbiEntryOrder {
  readonly sourceOrder: number;
  readonly declarationOrder: number;
}

/** One text for each place in the order of a program's ABI entries. */
export const abiOrderKey = ({ sourceOrder, declarationOrder }: AbiEntryOrder): string =>
  `${sourceOrder}:${declarationOrder}`;

/** What the index reads of a `PreparedIrAbiEntry`. */
interface AbiEntry {
  readonly plan: { readonly id: IrBindingId; readonly structuralReferenceKey?: string; readonly order: AbiEntryOrder };
  readonly contract: { readonly kind: string };
}
export interface AbiEntryIndex<Entry extends AbiEntry> {
  readonly byId: ReadonlyMap<IrBindingId, Entry>;
  /** The callable entries each structural reference key names. */
  readonly callables: ReadonlyMap<string, readonly Entry[]>;
  /** The {@link abiOrderKey} of each entry. */
  readonly orders: ReadonlySet<string>;
}

const indices = new WeakMap<readonly AbiEntry[], AbiEntryIndex<AbiEntry>>();

/** (#8962) The lookups of a program's ABI `entries`, built once for a sealed program: its frames, calls and setups ask. */
export function abiEntryIndex<Entry extends AbiEntry>(entries: readonly Entry[]): AbiEntryIndex<Entry> {
  const known = indices.get(entries);
  if (known) return known as AbiEntryIndex<Entry>;
  const byId = new Map<IrBindingId, Entry>();
  for (const entry of entries) byId.set(entry.plan.id, entry);
  // Only frame planning needs all candidates of a structural key, and the places taken. On an open
  // list all lookups must describe the same instant, even after a later edit.
  const collectCallables = () =>
    rowsByKey(entries, ({ plan, contract }) =>
      contract.kind === "callable" ? plan.structuralReferenceKey : undefined,
    );
  const collectOrders = () => new Set(entries.map(({ plan }) => abiOrderKey(plan.order)));
  if (!Object.isFrozen(entries)) return { byId, callables: collectCallables(), orders: collectOrders() };

  const callables = lazily(collectCallables);
  const orders = lazily(collectOrders);
  const index = {
    byId,
    get callables() {
      return callables();
    },
    get orders() {
      return orders();
    },
  };
  indices.set(entries, index);
  return index;
}
