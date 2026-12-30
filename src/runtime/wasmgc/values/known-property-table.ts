// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The property table of a new object whose first keys the compiler knows, written in one step at the keys' places. */
import { nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

interface TableTypes {
  readonly entryTypeIdx: TypeHandle;
  readonly mapTypeIdx: TypeHandle;
}
/** A key's text, and what pushes its entry. */
export type KnownEntry = readonly [text: string, entry: readonly NeutralInstr[]];

/**
 * A table of `capacity` places, a power of two and more than there are entries, that holds `entries` where inserting them
 * in this order puts them. No `sequence.set`: the passes on property layouts let only the functions they know write a table.
 */
export function knownPropertyTable(
  { entryTypeIdx, mapTypeIdx }: TableTypes,
  capacity: number,
  entries: readonly KnownEntry[],
  placements?: number[],
): NeutralInstr[] {
  const places = new Map<number, readonly NeutralInstr[]>();
  for (const [text, entry] of entries) {
    let place = nativeStringLiteralHash(text) & (capacity - 1);
    while (places.has(place)) place = (place + 1) & (capacity - 1);
    places.set(place, entry);
  }
  // The insertion order of this map is also the creation order of the names.
  if (placements) placements.push(...places.keys());
  const free: readonly NeutralInstr[] = [{ op: "object.null", type: entryTypeIdx }];
  return [
    ...Array.from({ length: capacity }, (_, place) => places.get(place) ?? free).flat(),
    { op: "sequence.new_fixed", type: mapTypeIdx, length: capacity },
  ];
}
