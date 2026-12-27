// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9925) Many short lists of numbers in one column, found by a number: the users of a value, or the writes to a slot. */
export class NumberLists {
  /** The items of `key` stand from `start[key]` up to `start[key + 1]`, in the order in which they were given. */
  readonly start: Int32Array;
  readonly items: Int32Array;

  /** `pairs` are a key and an item in turn. */
  constructor(
    readonly keyCount: number,
    pairs: readonly number[],
  ) {
    this.start = new Int32Array(keyCount + 1);
    this.items = new Int32Array(pairs.length / 2);
    const { start, items } = this;
    for (let at = 0; at < pairs.length; at += 2) start[pairs[at]! + 1]!++;
    for (let key = 0; key < keyCount; key++) start[key + 1] = start[key]! + start[key + 1]!;
    const free = start.slice();
    for (let at = 0; at < pairs.length; at += 2) items[free[pairs[at]!]!++] = pairs[at + 1]!;
  }

  /** The items of `key`, which has none if it is larger than all that were given. */
  of(key: number): Int32Array {
    return this.items.subarray(this.start[key], this.start[key + 1]);
  }
}
