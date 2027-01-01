// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9979: `includes`, `indexOf`, `join` and `concat` keep a proven array. */
import { describeArrays, type Program } from "./helpers/array-programs.js";

const PROGRAMS: readonly Program[] = [
  [
    "holes in a later array",
    "const a = [1, , NaN, -0]; const b = [0].concat(a, a); b.push(4); const c = [2, ...b, ...a]; c[1] = 9; return all(b) + all(c) + all(a);",
    ["[1, , NaN, -0]", "[0]", "[0].concat(a, a)", "[2, ...b, ...a]"],
  ],
  [
    "texts of elements that a prototype has",
    "class Q { constructor(v) { this.v = v; } toString() { this.v = 's'; return 'Q'; } } const q = new Q(1); class A extends Array {} A.prototype[1] = q; const a = new A(); a.length = 3; return a.join() + q.v;",
    [],
  ],
  [
    "a number or a text among numbers",
    "const a = [1, NaN, 2]; const f = (v) => show(a.includes(v)) + a.indexOf(v); return f('1') + f(NaN) + f(2) + f(undefined) + f(p);",
    ["[1, NaN, 2]"],
  ],
  ["the characters of a text", "const a = [...'121']; return a.indexOf('2') + a.join('-');", []],
  [
    "numbers found",
    "const a = [1.5, -0, NaN, 3]; a.push(3); return show(a.includes(0)) + show(a.includes(NaN)) + show(a.indexOf(NaN)) + show(a.indexOf(0)) + show(a.indexOf(3)) + show(a.includes(7)) + show(a.includes(undefined)) + show(a.includes(0 / 0));",
    ["[1.5, -0, NaN, 3]"],
  ],
  [
    "from an index on",
    "const a = [1, 2, 1, 2]; a.push(1); const s = [0, 1, -1, -2, -9, 9, 1.7, NaN, 1 / 0, -1 / 0]; let t = ''; for (let i = 0; i < s.length; i++) t += a.indexOf(2, +s[i]) + show(a.includes(1, +s[i])); return t;",
    ["[1, 2, 1, 2]", "[0, 1, -1, -2, -9, 9, 1.7, NaN, 1 / 0, -1 / 0]"],
  ],
  [
    "another type than the elements",
    "const a = [1, 2]; return show(a.includes('1')) + show(a.indexOf(p)) + show(a.indexOf(true)) + show(a.includes(null)) + show(a.indexOf(p.x > 5 ? '2' : 2));",
    ["[1, 2]"],
  ],
  [
    "any values found",
    "const q = new P(1, 2); const a = ['x', null, p, 0, NaN, true]; a.push('x'); return show(a.indexOf(p)) + show(a.indexOf(q)) + show(a.includes(null)) + show(a.indexOf('x', 1)) + show(a.includes(NaN)) + show(a.indexOf(NaN)) + show(a.includes(undefined)) + show(a.indexOf(-0)) + show(a.indexOf(1)) + show(a.indexOf('x' + ''));",
    ["['x', null, p, 0, NaN, true]"],
  ],
  [
    "holes, which are undefined for `includes`",
    "const a = [1]; a.length = 3; const b = [NaN, 1]; return show(a.includes(undefined)) + show(a.includes(NaN)) + show(b.includes(undefined)) + show(a.indexOf(NaN)) + show(a.indexOf(1));",
    ["[1]", "[NaN, 1]"],
  ],
  ["undefined by `indexOf`, which passes holes over", "const a = [1]; a.length = 3; return a.indexOf(undefined);", []],
  [
    "undefined by `indexOf` where nothing is undefined",
    "const a = [1, 2]; return a.indexOf(undefined) + a.indexOf(p.x > 5 ? undefined : 2);",
    ["[1, 2]"],
  ],
  [
    "an array in another one",
    "const a = [1]; const b = [a, [2]]; return show(b.indexOf(a)) + show(b.includes([2]));",
    ["[1]", "[a, [2]]", "[2]", "[2]"],
  ],
  [
    "texts of numbers",
    "const a = [1.5, -0, NaN, 1e21, 1 / 0]; a.push(4); return a.join() + a.join('') + a.join(' - ') + a.join(undefined) + [].join() + [7].join('x');",
    ["[1.5, -0, NaN, 1e21, 1 / 0]", "[]", "[7]"],
  ],
  ["texts of integers", "const a = [1, -2, 3]; return a.join('');", ["[1, -2, 3]"]],
  [
    "texts of holes, null and undefined",
    "const a = [1]; a.length = 3; const b = ['x', null, undefined, true, '', 2]; return a.join() + b.join('|') + [null].join();",
    ["[1]", "['x', null, undefined, true, '', 2]", "[null]"],
  ],
  [
    "texts between which another separator stands",
    "const a = ['a', 'b']; const f = (s) => a.join(s); return f('-') + f(undefined) + f();",
    ["['a', 'b']"],
  ],
  ["a separator that is no text", "const a = ['a', 'b']; return a.join(1) + a.join(null);", []],
  ["objects as text", "const a = [p, 1]; a.push({ toString() { return 'own'; } }); return a.join();", []],
  ["an array as text", "const a = [1, [2, 3]]; return a.join();", []],
  [
    "arrays one behind the other",
    "const a = [1, 2]; const b = [0.5]; b.push(3); const c = a.concat(b, a, 7, b); c.push(9); a[0] = 8; return all(a) + all(b) + all(c) + all(a.concat());",
    ["[1, 2]", "[0.5]", "a.concat(b, a, 7, b)", "a.concat()"],
  ],
  [
    "arrays of other elements",
    "const a = [1]; const b = a.concat(['x', null], p.x, true); return all(b) + a.length + b.indexOf('x');",
    ["[1]", "['x', null]", "a.concat(['x', null], p.x, true)"],
  ],
  [
    "an argument that changes the array",
    "const a = [1, 2]; const b = a.concat(a.push(3), a.push(4)); return all(a) + all(b);",
    ["[1, 2]", "a.concat(a.push(3), a.push(4))"],
  ],
  [
    "holes that stay holes",
    "const a = [1]; a.length = 3; const b = a.concat([2], a); return all(b) + b.join();",
    ["[1]", "[2]", "a.concat([2], a)"],
  ],
  [
    "holes that a loop passes over later",
    "const a = [1]; a.length = 3; let n = 0; a.concat([2]).forEach(() => n++); return n;",
    [],
  ],
  [
    "a list that grows by itself",
    "let a = [0]; for (let i = 0; i < 20; i++) a = a.concat(i * 1.5); let b = []; for (let i = 0; i < 5; i++) b = b.concat([i, 'x']); return a.join() + all(b);",
    ["[0]", "a.concat(i * 1.5)", "[]", "b.concat([i, 'x'])", "[i, 'x']"],
  ],
  ["one that is used in other ways", "const a = [3, 1]; return a.concat([2]).toReversed().join() + a.length;", []],
  [
    "an instance, which could bring its own elements",
    "const a = [1]; const b = a.concat(p); return b.length + show(b[1]);",
    [],
  ],
  ["an array or none", "const a = [1]; const b = a.concat(p.x > 5 ? [2] : null); return all(b);", []],
  [
    "`Symbol.isConcatSpreadable`",
    "const a = [1]; const b = [2]; b[Symbol.isConcatSpreadable] = false; return a.concat(b).length;",
    [],
  ],
  [
    "`Symbol.isConcatSpreadable` for all",
    "Array.prototype[Symbol.isConcatSpreadable] = false; const n = [1].concat([2]).length; delete Array.prototype[Symbol.isConcatSpreadable]; return n;",
    [],
  ],
  [
    "null",
    "const a = p.x > 5 ? [1] : null; return thrown(() => a.join()) + thrown(() => a.includes(1)) + thrown(() => a.concat([2]).length);",
    ["[1]", "[2]", "a.concat([2])"],
  ],
  [
    "an element far away",
    "const a = [1, 2]; a[9000000] = 3; const b = [0].concat(a); return show(a.indexOf(3)) + show(a.includes(undefined)) + b.length + show(b[9000001]);",
    ["[1, 2]", "[0]", "[0].concat(a)"],
  ],
  [
    "all of them",
    "const a = [3, 1, 2]; a.push(5); return a.concat([4]).filter((x) => x > 1).map((x) => x * 2).join('+') + a.slice(1).join() + [...a, 1].indexOf(1);",
    [
      "[3, 1, 2]",
      "a.concat([4])",
      "[4]",
      "a.concat([4]).filter((x) => x > 1)",
      "a.concat([4]).filter((x) => x > 1).map((x) => x * 2)",
      "a.slice(1)",
      "[...a, 1]",
    ],
  ],
];

describeArrays("#9979", PROGRAMS);
