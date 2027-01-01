// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9944: the methods that call a function for each element keep a proven array. */
import { describeArrays, type Program } from "./helpers/array-programs.js";

const PROGRAMS: readonly Program[] = [
  [
    "functions",
    "const a = [(x) => x + 1, (x) => x * 2]; const s = a.reduce((v, f) => f(v), 3); let n = 0; a.forEach((f) => { n = f(n); }); const g = a.find((f) => f(5) > 7); return s + n + g(2) + a.filter((f) => f(1) > 1).length;",
    ["[(x) => x + 1, (x) => x * 2]", "a.filter((f) => f(1) > 1)"],
  ],
  [
    "every element, in turn",
    "const a = [1.5, -0, NaN]; a.push(4); let s = ''; a.forEach((x, i, of) => { s += show(x) + i + (of === a); }); return s + show(a.forEach((x) => x));",
    ["[1.5, -0, NaN]"],
  ],
  [
    "an array that grows meanwhile",
    "const a = [1, 2]; let s = ''; a.forEach((x) => { a.push(x * 2); s += x; }); return s + all(a);",
    ["[1, 2]"],
  ],
  [
    "an array that grows far meanwhile",
    "const a = [1, 2, 3]; let s = 0; a.forEach((x) => { if (x < 3) for (let i = 0; i < 40; i++) a.push(i); s += x; }); return s + ',' + a.length;",
    ["[1, 2, 3]"],
  ],
  [
    "sums",
    "const a = [1, 2, 3]; a.push(4); return a.reduce((s, x) => s + x, 0) + ',' + a.reduce((s, x) => s - x) + ',' + a.reduce((s, x, i, of) => s + i + of.length, '');",
    ["[1, 2, 3]"],
  ],
  [
    "one element without a start",
    "const a = [5]; const b = []; b.push(1); return show(a.reduce(() => 9)) + show(b.reduce(() => 9));",
    ["[5]", "[]"],
  ],
  [
    "nothing to reduce",
    "const a = []; if (p.x > 5) a.push(1); return thrown(() => a.reduce((s, x) => s + x)) + show(a.reduce((s, x) => s + x, 3)) + show(a.reduce((s, x) => s + x, undefined));",
    ["[]"],
  ],
  ["a start that changes the array", "const a = [1, 2]; return a.reduce((s, x) => s + x, a.push(10));", ["[1, 2]"]],
  [
    "an array as the result",
    "const a = [1, 2, 3]; const b = a.reduce((s, x) => { s.push(x * 0.5); return s; }, []); return all(b);",
    ["[1, 2, 3]", "[]"],
  ],
  [
    "a copy for each step",
    "const a = [1, 2, 3]; return all(a.reduce((s, x) => [...s, x + 0.5], []));",
    ["[1, 2, 3]", "[]", "[...s, x + 0.5]"],
  ],
  [
    "some of them",
    "const a = [1.5, -0, NaN, 3]; const b = a.filter((x) => x > 1); b.push(7); return all(a) + all(b) + all(a.filter((x) => x)) + all(a.filter(() => '')) + all(a.filter((x, i) => i % 2));",
    [
      "[1.5, -0, NaN, 3]",
      "a.filter((x) => x > 1)",
      "a.filter((x) => x)",
      "a.filter(() => '')",
      "a.filter((x, i) => i % 2)",
    ],
  ],
  [
    "some of any values",
    "const a = ['x', null, p, 0, 'y']; const b = a.filter((x) => x); b[0] = null; return all(b) + (b[1] === p);",
    ["['x', null, p, 0, 'y']", "a.filter((x) => x)"],
  ],
  [
    "a store by the function",
    "const a = [1, 2, 3]; const b = a.filter((x, i) => { a[i] = 9; return true; }); return all(a) + all(b);",
    [],
  ],
  [
    "a chosen array that is used in other ways",
    "const a = [3, 1, 2]; a.push(0); return a.filter((x) => x > 0).toReversed().join() + all(a);",
    ["[3, 1, 2]"],
  ],
  [
    "a chain",
    "const a = [1, 2, 3, 4]; a.push(5); return a.map((x) => x + 1).filter((x) => x > 2).reduce((s, x) => s + x, 0);",
    ["[1, 2, 3, 4]", "a.map((x) => x + 1)", "a.map((x) => x + 1).filter((x) => x > 2)"],
  ],
  [
    "searches",
    "const a = [1, 2, 3]; a.push(2); let n = 0; const f = (x) => { n++; return x === 2; }; return show(a.find(f)) + show(a.findIndex(f)) + show(a.some(f)) + show(a.every(f)) + n;",
    ["[1, 2, 3]"],
  ],
  [
    "searches that find nothing",
    "const a = [1, 2, 3]; const f = (x) => x > 5; const g = (x) => x < 5; return show(a.find(f)) + show(a.findIndex(f)) + show(a.some(f)) + show(a.every(g));",
    ["[1, 2, 3]"],
  ],
  [
    "searches in nothing",
    "const a = []; if (p.x > 5) a.push(1); const f = () => true; return show(a.find(f)) + show(a.findIndex(f)) + show(a.some(f)) + show(a.every(() => false));",
    ["[]"],
  ],
  [
    "answers that are no Booleans",
    "const a = [0, NaN, 2]; return show(a.find((x) => x)) + show(a.findIndex(() => null)) + show(a.some(() => 'x')) + show(a.every(() => undefined)) + show(a.every(() => p)) + show(a.some(() => -0));",
    ["[0, NaN, 2]"],
  ],
  [
    "a found element that the function replaces",
    "const a = [1, 2]; return show(a.find((x, i) => { a[i] = 8; return x === 2; })) + all(a);",
    [],
  ],
  [
    "a found object",
    "const a = [p, null, 'x']; const f = a.find((x) => x); return (f === p) + show(a.find((x) => x === null)) + show(a.find((x) => x === 5));",
    ["[p, null, 'x']"],
  ],
  [
    "a function that keeps all its arguments",
    "const a = [1, 2]; let s = ''; a.forEach(function () { s += arguments.length + ':' + arguments[1]; }); a.forEach(function (x) { s += (() => arguments.length)(); }); a.forEach((...all) => { s += all.length; }); return s;",
    [],
  ],
  [
    "defaults",
    "const a = [1, 2]; a.push(3); let s = ''; a.forEach((x, i = 7, of = [], more = 5) => { s += x + i + of.length + more; }); return s;",
    ["[1, 2]"],
  ],
  [
    "one of several functions",
    "const a = [1, 2]; const f = p.x > 5 ? (x) => x : (x, i) => x * 10 + i; return a.reduce((s, x, i) => s + f(x, i), 0) + all(a.map(f));",
    ["[1, 2]", "a.map(f)"],
  ],
  [
    "an error out of the function",
    "const a = [1, 2, 3]; let n = 0; const t = thrown(() => a.forEach((x) => { n += x; if (x === 2) throw new TypeError(); })); return t + n;",
    ["[1, 2, 3]"],
  ],
  [
    "an element far away",
    "const a = [1, 2]; a.push(3); let s = 0; a.forEach(() => { a[9000000] = 5; s++; }); return s + ',' + a.length;",
    [],
  ],
  [
    "holes",
    "const a = [1, , 3]; let n = 0; a.forEach(() => n++); a.filter(() => n++); a.reduce(() => n++); a.some(() => { n++; }); return n;",
    [],
  ],
  [
    "an array that gets shorter",
    "const a = [1, 2, 3]; let n = 0; a.forEach(() => { n++; a.pop(); }); return n + show(a.find(() => true)) + show([1].find(() => { return false; }));",
    ["[1]"],
  ],
  [
    "null",
    "const a = p.x > 5 ? [1] : null; return thrown(() => a.forEach((x) => x)) + thrown(() => a.reduce((s, x) => s + x, 0)) + thrown(() => a.some((x) => x));",
    ["[1]"],
  ],
  [
    "something that is no function",
    "const a = [1]; const f = p.x > 5 ? (x) => x : 5; return thrown(() => a.forEach(f)) + thrown(() => a.filter());",
    [],
  ],
  [
    "a `this` for the function",
    "const a = [1]; let s; a.forEach(function () { s = this.q; }, { q: 4 }); return s;",
    [],
  ],
  [
    "another species",
    "const a = [1]; a.constructor = { [Symbol.species]: function () { this.q = 1; } }; return a.filter(() => true).q;",
    [],
  ],
];

describeArrays("#9944", PROGRAMS);
