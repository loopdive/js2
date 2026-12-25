// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9325) The copy of a loop that takes array elements as Numbers (#9074) leaves for the general loop where an element
// is none. An element in the condition of a loop inside it makes that jump start in a condition.
import { describe, expect, it } from "vitest";
import { expected, runAll } from "./helpers/number-vector-programs.js";

/** Functions of an array and its last index. */
const LOOPS: Readonly<Record<string, string>> = {
  whileInWhile: `function whileInWhile(a, n) {
  let i = 0, j = n;
  while (i <= j) { while (a[i] < 3) i++; while (a[j] > 3) j--; if (i <= j) { i++; j--; } }
  return i * 100 + j;
}`,
  doLoops: `function doLoops(a, n) {
  let i = 0, passes = 0;
  do { do { i++; passes += 1; if (passes > 90) break; } while (a[i] < 4); passes += 2; } while (a[i] >= 4 && passes < 99);
  return i * 100 + passes;
}`,
  forLoops: `function forLoops(a, n) {
  let s = 0;
  for (let i = 0; i <= n && a[i] < 9; i++) for (let j = i; a[j] > 2; j--) s += a[j] * i;
  return s;
}`,
  plainJumps: `function plainJumps(a, n) {
  let s = 0, i = 0;
  while (i <= n) { let j = n; i++; while (a[j] > 0) { j--; if (a[j] === 5) continue; if (s > 200) break; s += j; } if (s > 300) break; }
  return s * 100 + i;
}`,
  labelledJumps: `function labelledJumps(a, n) {
  let s = 0, i = 0;
  outer: while (a[i] < 8) {
    i++; let j = 0;
    middle: while (a[j] < 7) { j++; while (a[j] > a[i]) { j++; s++; if (a[j] === 6) continue middle; if (s > 60) break outer; if (j > n) continue outer; } if (j > n) break; }
  }
  return s * 100 + i;
}`,
};

/** All numbers, and arrays where some passes run before an element that is none. */
const ARRAYS = [
  "x * 7 % 11",
  "x % 5 + 0.5",
  'x === 6 ? "4" : x * 5 % 8',
  "x === 9 ? undefined : x % 7",
  "x < 4 ? x : true",
];

const caller = (name: string, element: string, at: number): string =>
  `export function ${name}${at}() { const a = []; for (let x = 0; x < 16; x++) a.push(${element}); return Number(${name}(a, 15)); }`;

describe.each(["standalone", "linear"] as const)("#9325 on %s", (target) => {
  it.each(Object.entries(LOOPS))("elements in the conditions of nested loops: %s", async (name, loops) => {
    const source = [loops, ...ARRAYS.map((element, at) => caller(name, element, at))].join("\n");
    const names = ARRAYS.map((_, at) => `${name}${at}`);
    const { values } = await runAll(source, names, target);
    expect(values).toEqual(names.map((each) => expected(source, each)));
  });
});
