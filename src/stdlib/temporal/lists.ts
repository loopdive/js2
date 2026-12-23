// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — searching a list or a text without a method of `Array` or `String`, which the program can replace.

/** The first position of `value` from `start` on, or -1. */
export function indexOf(list: ArrayLike<string>, value: string, start = 0): number {
  for (let index = start; index < list.length; index++) {
    if (list[index] === value) return index;
  }
  return -1;
}
