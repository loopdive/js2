// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#3159) `toSorted()` of numbers and booleans, around the lengths where a merge sort changes its method. */
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SRC = `
function build(n: number, mode: number): number[] {
  const a: number[] = [];
  let x = 88172645;
  let i = 0;
  while (i < n) {
    if (mode === 0) {
      x = (x * 1103515245 + 12345) % 2147483648;
      a.push(x - 1073741824);
    } else if (mode === 1) {
      a.push(n - i);
    } else {
      a.push(i - Math.floor(i / 7) * 7);
    }
    i = i + 1;
  }
  return a;
}
export function sortedAt(n: number, mode: number, idx: number): number {
  const s = build(n, mode).toSorted();
  return s[idx];
}
export function isSorted(n: number, mode: number): number {
  const s = build(n, mode).toSorted();
  let i = 1;
  while (i < s.length) {
    if (s[i] < s[i - 1]) return 0;
    i = i + 1;
  }
  return 1;
}
export function boolCountTrue(n: number): number {
  const b: boolean[] = [];
  let i = 0;
  while (i < n) {
    b.push(i - Math.floor(i / 3) * 3 === 0 ? false : true);
    i = i + 1;
  }
  const s = b.toSorted();
  // after a stable sort, all false precede all true; count leading falses
  let c = 0;
  let j = 0;
  while (j < s.length && !s[j]) {
    c = c + 1;
    j = j + 1;
  }
  // verify the tail is all-true (monotone)
  let k = c;
  while (k < s.length) {
    if (!s[k]) return -1;
    k = k + 1;
  }
  return c;
}
export function nanNumericSort(n: number): number {
  // Build a large numeric vec (via push → unambiguous f64 numeric Timsort)
  // whose every 5th slot is NaN, the rest a descending ramp. NaN compares
  // are all-false, so a comparison sort's ordering of the finite elements
  // relative to NaNs is implementation-defined (and bit-matched to the
  // deleted hand kernel in the PR sweep) — we assert only the robust
  // invariants: the sort completes without trapping, preserves length, and
  // drops no NaNs. Returns:
  //   -1  if the length changed,
  //   -2  if the NaN count changed,
  //   else the number of NaNs (proof they survived the merge/copy paths).
  const a: number[] = [];
  let i = 0;
  let nans = 0;
  while (i < n) {
    if (i - Math.floor(i / 5) * 5 === 0) {
      a.push(0 / 0);
      nans = nans + 1;
    } else {
      a.push(n - i);
    }
    i = i + 1;
  }
  const s = a.toSorted();
  if (s.length !== n) return -1;
  let seenNan = 0;
  let j = 0;
  while (j < s.length) {
    if (s[j] !== s[j]) seenNan = seenNan + 1;
    j = j + 1;
  }
  if (seenNan !== nans) return -2;
  return nans;
}
`;

const LENGTHS = [0, 1, 2, 3, 63, 64, 65, 128, 129, 256, 500];

describe("#3159 toSorted answers as Node does", async () => {
  const js2 = await js2Exports(SRC);
  const node = nodeExports(SRC);

  it.each(LENGTHS)("%d elements", (length) => {
    for (const mode of [0, 1, 2]) {
      for (let index = 0; index < length; index++) {
        expect(js2.sortedAt!(length, mode, index), `mode ${mode}, element ${index}`).toBe(
          node.sortedAt!(length, mode, index),
        );
      }
      expect(js2.isSorted!(length, mode)).toBe(node.isSorted!(length, mode));
    }
    expect(js2.boolCountTrue!(length)).toBe(node.boolCountTrue!(length));
    expect(js2.nanNumericSort!(length)).toBe(node.nanNumericSort!(length));
  });
});
