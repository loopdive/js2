// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#1982) A value on the stack is computed at its use, which moves its reads and effects behind the rows in between:
 * in `const t = b.v + 0; b.v = b.v * 10; return t + b.v` the read of `b.v` inside `t` would come after the write.
 * Going backwards through a block, `scheduleBlocks` finds where each row would run, and stores a value where it is
 * defined if a row in between conflicts with it.
 *
 * Rows that run at the same place run in the order of the tree. That is the order of the block only where one consumes
 * the other: operands come before their consumer, unless `canRunInside` says that it reads before them. The operands of
 * one row may stand in any order (`select` computes its condition last), so they are checked like all others.
 *
 * Nested regions need no schedule: `ValuePlaces` stores their values where they are defined.
 */
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { entryUseCount } from "../packed/regions.js";
import { canRunInside, effectsArePure, effectsConflict } from "./effects.js";
import { Place, type ValuePlaces } from "./value-places.js";

/** A row that nothing runs. */
export const NEVER = 0x7fffffff;

/** Where each row of a block runs. */
export interface EmissionSchedule {
  /** The rows of the block, in order. */
  readonly rows: Int32Array;
  /** For each of `rows`, the index of the row it runs with; the count of rows for the terminator, or `NEVER`. */
  readonly runsAt: Int32Array;
}

/** The rows of the buffer that starts with `first`. */
export function rowsOf(packed: PackedFunction, first: number): Int32Array {
  let count = 0;
  for (let row = first; row !== NONE; row = packed.next[row]!) count++;
  const rows = new Int32Array(count);
  for (let row = first, index = 0; row !== NONE; row = packed.next[row]!) rows[index++] = row;
  return rows;
}

/** The schedule of each block. Stores what may not wait for its use. */
export function scheduleBlocks(places: ValuePlaces): EmissionSchedule[] {
  // Where the first use of each value runs. One that two blocks use is stored, so nobody asks for it.
  const usedAt = new Int32Array(places.place.length).fill(NEVER);
  return Array.from({ length: places.packed.blockCount }, (_, block) => scheduleBlock(places, block, usedAt));
}

function scheduleBlock(places: ValuePlaces, block: number, usedAt: Int32Array): EmissionSchedule {
  const { packed } = places;
  const rows = rowsOf(packed, packed.blockFirst[block]!);
  const schedule = { rows, runsAt: new Int32Array(rows.length) };
  const use = (start: number, count: number, at: number): void => {
    for (let index = start; index < start + count; index++) {
      const value = packed.operands[index]!;
      usedAt[value] = Math.min(at, usedAt[value]!);
    }
  };
  use(packed.blockUses[block]!, packed.blockUseCount[block]!, rows.length);
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    const at = placeInSchedule(places, schedule, index, usedAt);
    schedule.runsAt[index] = at;
    if (at !== NEVER) use(packed.uses[row]!, entryUseCount(packed, row), at);
  }
  return schedule;
}

/** Where the row at `index` runs, all behind it being placed. */
function placeInSchedule(places: ValuePlaces, schedule: EmissionSchedule, index: number, usedAt: Int32Array): number {
  const row = schedule.rows[index]!;
  if (places.runsInPlace(row)) return index;
  const value = places.packed.result[row]!;
  const at = usedAt[value]!;
  if (at === NEVER || !crossesConflict(places, schedule, index, at)) return at;
  places.place[value] = Place.stored;
  return index;
}

/** Whether a row behind `index` that conflicts with it runs before `at`, or there but not as its consumer. */
function crossesConflict(places: ValuePlaces, { rows, runsAt }: EmissionSchedule, index: number, at: number): boolean {
  const { packed, effects } = places;
  const own = effects.of(rows[index]!);
  if (effectsArePure(own)) return false;
  const value = packed.result[rows[index]!]!;
  for (let behind = index + 1; behind <= at && behind < rows.length; behind++) {
    const row = rows[behind]!;
    if (runsAt[behind]! > at || !effectsConflict(own, effects.of(row))) continue;
    // Asked last, since the answer walks the tree.
    if (runsAt[behind] === at && canRunInside(own, packed.sources[row]!) && consumes(places, row, value)) continue;
    return true;
  }
  return false;
}

/** Whether `row` computes `target`, itself or through values on the stack. */
function consumes({ packed, place, definition }: ValuePlaces, row: number, target: number): boolean {
  const seen = new Set<number>();
  const open = [row];
  while (open.length > 0) {
    const next = open.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    const start = packed.uses[next]!;
    const end = start + entryUseCount(packed, next);
    for (let use = start; use < end; use++) {
      const value = packed.operands[use]!;
      if (value === target) return true;
      if (place[value] !== Place.stored && definition[value] !== NONE) open.push(definition[value]!);
    }
  }
  return false;
}
