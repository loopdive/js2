// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10831: `reverse` and `fill` keep a proven array. */
import { describeArrays, type Program } from "./helpers/array-programs.js";

const PROGRAMS: readonly Program[] = [
  [
    "numbers the other way round",
    "const a = [3, 1.5, -0, NaN]; a.push(7); const b = a.reverse(); return show(a === b) + all(a) + all(a.slice(1).reverse());",
    ["[3, 1.5, -0, NaN]", "a.slice(1)"],
  ],
  [
    "int32s with a few other numbers",
    "const a = [3, 1, 2]; a.push(2147483648, -2147483648, 0.5); a.reverse(); return all(a) + all(a.reverse());",
    ["[3, 1, 2]"],
  ],
  [
    "none, one and two elements",
    "const a = []; let s = all(a.reverse()); a.push(1); s += all(a.reverse()); a.push(2); return s + all(a.reverse());",
    ["[]"],
  ],
  ["holes and undefined", "const a = [3, , 1, undefined]; a[6] = 0; return all(a.reverse());", ["[3, , 1, undefined]"]],
  [
    "an array that gets shorter",
    "const a = [1, 2, 3]; a.pop(); a.reverse(); a.length = 1; return all(a.reverse());",
    ["[1, 2, 3]"],
  ],
  [
    "any values",
    "const a = ['x', null, p, 2]; a.push(undefined, true); return all(a.reverse());",
    ["['x', null, p, 2]"],
  ],
  [
    "an element far away",
    "const a = [3, 1]; a[9000000] = 2; a.reverse(); return show(a[0]) + show(a[1]) + show(a[8999999]) + show(a[9000000]) + a.length;",
    ["[3, 1]"],
  ],
  [
    "holes that the console prints",
    "const a = [3, , 1]; a.push(4); a.reverse(); if (p.x > 5) console.log(a); return all(a);",
    [],
  ],
  [
    "a new array filled",
    "const a = new Array(5).fill(0); a[2] = 1.5; const b = new Array(3).fill(p); return all(a) + all(b);",
    [],
  ],
  [
    "parts filled",
    "const a = [1, 2, 3, 4, 5]; const s = [0, 1, -1, -2, -9, 9, 1.7, NaN, 1 / 0, -1 / 0]; let t = ''; for (let i = 0; i < 10; i++) { t += all(a.fill(i, +s[i])) + all(a.fill(-i, 1, +s[i])) + all(a.fill(0.5, +s[i], +s[9 - i])); } return t;",
    ["[1, 2, 3, 4, 5]", "[0, 1, -1, -2, -9, 9, 1.7, NaN, 1 / 0, -1 / 0]"],
  ],
  [
    "undefined as the value and as bounds",
    "const a = [1, 2, 3]; a.push(4); return all(a.fill(7, 1, undefined)) + all(a.fill(undefined, 2));",
    [],
  ],
  ["arguments that change the array", "const a = [1, 2]; a.fill(a.push(3), a.push(4) - 3); return all(a);", ["[1, 2]"]],
  [
    "other values than before",
    "const a = [1, 2]; a.fill('x', 1); const b = ['a']; b.push('b'); b.fill(null, 0, 1); return all(a) + all(b);",
    ["[1, 2]", "['a']"],
  ],
  ["bounds that are no numbers", "const a = [1, 2, 3]; return all(a.fill(0, '1'));", []],
  ["nothing given", "const a = [1, 2, 3]; return all(a.fill());", []],
  [
    "null",
    "const a = p.x > 5 ? [1] : null; return thrown(() => a.reverse().length) + thrown(() => a.fill(1).length);",
    ["[1]"],
  ],
  [
    "arguments that `reverse` ignores",
    "const a = [1, 2]; let n = 0; a.push(4); a.reverse(n++, a.push(5)); return n + all(a);",
    [],
  ],
];

describeArrays("#10831 reverse and fill of proven arrays", PROGRAMS);
