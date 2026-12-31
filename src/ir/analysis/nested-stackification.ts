// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { askedByPart } from "../packed/by-part.js";
import { NONE } from "../packed/packed-function.js";
import { entryUseCount } from "../packed/regions.js";
import { canRunInside, effectsArePure, effectsConflict } from "./effects.js";
import { Place, type ValuePlaces } from "./value-places.js";

const isSlotRead = askedByPart((instr) => instr.kind === "slot.read");
const readsStringSlot = askedByPart((instr) => instr.kind === "slot.read" && instr.resultType?.kind === "string");

/** Keep eligible single-use values in nested buffers on the Wasm stack. */
export function stackifyMovableNestedValues(places: ValuePlaces): void {
  // A value stands in front of what uses it, so none that `runsBesideUse` asks about has been changed yet.
  places.packed.forEachInstruction((row) => {
    const value = places.packed.result[row]!;
    if (value !== NONE && places.place[value] === Place.stored && runsBesideUse(places, row, value))
      places.place[value] = Place.atUse;
  });
}

/** Whether `value` may be computed where the tree of its only use is, with nothing in between that sees a difference. */
function runsBesideUse(places: ValuePlaces, row: number, value: number): boolean {
  const { packed, effects, useCount, useRegion, user } = places;
  const region = places.region[row]!;
  const own = effects.of(row);
  const isOnlyUsedHere = (used: number): boolean => useCount[used] === 1 && useRegion[used] === region;
  if (!places.isNested(region) || !isOnlyUsedHere(value) || user[value] === NONE || effectsArePure(own)) return false;

  const movesString = readsStringSlot(packed, row);
  const blocks = (between: number): boolean => {
    const others = effects.of(between);
    if (effectsArePure(others)) return false;
    return !movesString || !isSlotRead(packed, between) || effectsConflict(own, others);
  };
  const isClear = (from: number, to: number): boolean => {
    for (let between = packed.next[from]!; between !== to; between = packed.next[between]!)
      if (blocks(between)) return false;
    return true;
  };

  // Follow pure values with one use to the row that runs in place, or to the end of the region.
  let last = user[value]!;
  let end = last;
  while (!places.runsInPlace(last)) {
    const result = packed.result[last]!;
    if (!effectsArePure(effects.of(last)) || !isOnlyUsedHere(result) || !isClear(last, user[result]!)) return false;
    end = user[result]!;
    if (end === NONE) {
      if (!movesString) return false;
      break;
    }
    last = end;
  }
  return isClear(row, end) && canRunInside(own, packed.sources[last]!);
}

const MAX_TREE_DEPTH = 500;

/**
 * Stores a value where it is defined once the tree that its use would emit gets too deep: the emission recurses, and a
 * long row of `s = s + x` is one tree (#9053). That is between the value's operands and its use, so it reorders nothing.
 */
export function splitDeepTrees({ packed, place }: ValuePlaces): void {
  const depths = new Int32Array(place.length);
  packed.forEachInstruction((row) => {
    const value = packed.result[row]!;
    if (value === NONE || place[value] === Place.stored) return;
    const start = packed.uses[row]!;
    const end = start + entryUseCount(packed, row);
    let deepest = 0;
    for (let use = start; use < end; use++) deepest = Math.max(deepest, depths[packed.operands[use]!]!);
    if (deepest + 1 < MAX_TREE_DEPTH) depths[value] = deepest + 1;
    else place[value] = Place.stored;
  });
}
