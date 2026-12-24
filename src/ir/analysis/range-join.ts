// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a place that several values flow to can hold, found by a fixpoint that starts empty (#8891). */
import { I32_MAX, I32_MIN } from "./counter-bounds.js";
import { unionRange, type IntegerRange } from "./integer-range.js";

/** What a value can be; `null` is anything else but an integer: a fraction, NaN or `-0`. */
export type Found = IntegerRange | null;

/** How often a place may grow by what flows to it. After that it grows to the next bound that matters. */
const EXACT_ROUNDS = 3;
const UPPER_BOUNDS = [I32_MAX, 2 ** 32 - 1, Number.MAX_SAFE_INTEGER];
const LOWER_BOUNDS = [0, I32_MIN, Number.MIN_SAFE_INTEGER];

export class RangeJoin {
  /** Absent as long as nothing has reached the place. */
  found?: Found;
  private growths = 0;

  /** Takes over what flows to the place, on top of what it holds where the fixpoint `grows`. Answers a change. */
  update(flowing: Found | undefined, grows: boolean): boolean {
    const next = grows ? this.grown(flowing) : flowing;
    if (isSameRange(this.found, next)) return false;
    this.found = next;
    this.growths++;
    return true;
  }

  private grown(flowing: Found | undefined): Found | undefined {
    const { found, growths } = this;
    const next = unionOfFound([found, flowing]);
    if (!next || !found || growths < EXACT_ROUNDS) return next;
    // Every bound of a range is a safe integer, and so is the last one of each list.
    const min = next.min < found.min ? LOWER_BOUNDS.find((bound) => bound <= next.min)! : next.min;
    const max = next.max > found.max ? UPPER_BOUNDS.find((bound) => bound >= next.max)! : next.max;
    return { min, max };
  }
}

/** What is one of several; those not reached yet add nothing. */
export function unionOfFound(ranges: readonly (Found | undefined)[]): Found | undefined {
  const reached = ranges.filter((range) => range !== undefined);
  if (reached.length === 0) return undefined;
  return reached.reduce((all, range) => all && range && unionRange(all, range));
}

export function isSameRange(before: Found | undefined, after: Found | undefined): boolean {
  return before === after || (!!before && !!after && before.min === after.min && before.max === after.max);
}
