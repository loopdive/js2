// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11114: an array that holds undefined is a proven one where it has no holes. */
import { describeArrays, type Program } from "./helpers/array-programs.js";

const COUNTED = "let n = 0; const count = (x) => { n++; return x; };";

const PROGRAMS: readonly Program[] = [
  [
    "a table turned again and again",
    "let m = [[1, 2], [3, 4]]; for (let k = 0; k < 3; k++) m = m[0].map((_, j) => m.map((r) => r[j]).reverse()); return all(m[0]) + all(m[1]);",
    ["[[1, 2], [3, 4]]", "[1, 2]", "[3, 4]", "m.map((r) => r[j])", "m[0].map((_, j) => m.map((r) => r[j]).reverse())"],
  ],
  [
    "rows of different lengths",
    "let m = [[1, 2, 3], [4]]; for (let k = 0; k < 2; k++) m = m[0].map((_, j) => m.map((r) => r[j])); return m.map((r) => all(r)).join();",
    [
      "[[1, 2, 3], [4]]",
      "[1, 2, 3]",
      "[4]",
      "m.map((r) => all(r))",
      "m.map((r) => r[j])",
      "m[0].map((_, j) => m.map((r) => r[j]))",
    ],
  ],
  [
    "undefined in a literal, pushed, spread and made",
    `${COUNTED} const a = [1, undefined]; a.push(undefined); const b = [...a]; const c = Array.from({ length: 2 }, (_, i) => (i ? undefined : 1)); a.map(count); b.forEach(count); c.some(count); return n + all(a.map(count));`,
    [
      "[1, undefined]",
      "[...a]",
      "Array.from({ length: 2 }, (_, i) => (i ? undefined : 1))",
      "a.map(count)",
      "a.map(count)",
    ],
  ],
  [
    "undefined looked for",
    "const a = [1, undefined]; a.push(2); return show(a.indexOf(undefined)) + a.length;",
    ["[1, undefined]"],
  ],
  [
    "an element looked for that is undefined",
    "const a = [3, undefined, 5, undefined]; const v = a[1]; return show(a.indexOf(v)) + show(a.includes(v)) + a.filter((x, i) => a.indexOf(x) === i).length;",
    ["[3, undefined, 5, undefined]", "a.filter((x, i) => a.indexOf(x) === i)"],
  ],
  [
    "a copy that other code lists",
    "const a = [1, undefined]; const b = a.slice(); let n = 0; b.foo = 1; b.forEach(() => { n++; }); return n + Object.keys(b).join() + show(1 in b);",
    [],
  ],
  [
    "a copy that gets shorter",
    "const a = [1, undefined, 3]; const b = a.slice(); b.splice(0, 1); let n = 0; b.forEach(() => { n++; }); return n;",
    [],
  ],
  ["a hole in a literal", `${COUNTED} const a = [1, , undefined]; a.map(count); return n + all(a);`, []],
  ["holes of a length", `${COUNTED} const a = new Array(3); a.push(undefined); a.forEach(count); return n;`, []],
  [
    "a hole that `globalThis.Array` makes",
    `${COUNTED} const a = globalThis.Array(2); a.push(1); a.forEach(count); return n;`,
    [],
  ],
  [
    "holes in a copy",
    `${COUNTED} const a = [1, , 3]; a.slice().map((x) => x).concat([4]).forEach(count); return n;`,
    [],
  ],
  ["a store past the end", `${COUNTED} const a = [1]; a[3] = undefined; a.forEach(count); return n;`, []],
  ["an element taken out", `${COUNTED} const a = [1, 2, undefined]; delete a[1]; a.forEach(count); return n;`, []],
  [
    "elements that go during the visit",
    "let n = 0; const a = [1, undefined, 3]; a.forEach(() => { n++; a.pop(); }); return n;",
    [],
  ],
  [
    "undefined behind the sorted ones, printed",
    "const a = [3, undefined, 1]; a.push(undefined); a.sort((x, y) => x - y); if (p.x > 5) console.log(a); return all(a);",
    [],
  ],
];

describeArrays("#11114 undefined is no hole", PROGRAMS);
