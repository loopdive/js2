// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9848: `for-of`, `map` and `Array.from` with a length leave a proven array what it is. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { checkClaims } from "./helpers/type-claims.js";
import { engineAnswerOf, POINT, run } from "./helpers/sealed-programs.js";

const SHOW = `function show(v) { return v === 0 && 1 / v < 0 ? "-0" : typeof v === "object" && v ? "object" : typeof v + v; }
function thrown(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : e instanceof RangeError ? "RangeError" : e; } }
const p = new P(1, 2);`;

/** The body of a function, and the texts of exactly the arrays in it that are proven ones. */
type Program = readonly [name: string, body: string, proven: readonly string[]];

const LOOPS: readonly Program[] = [
  ["numbers", "const a = [1, 2.5, -0]; return all(a);", ["[1, 2.5, -0]"]],
  ["holes", "const a = [1, , 3]; return all(a);", ["[1, , 3]"]],
  ["holes up to a length", "const a = [4]; a.length = 3; return all(a);", ["[4]"]],
  [
    "values of several types",
    "const a = ['x', null, undefined, p, true]; return all(a);",
    ["['x', null, undefined, p, true]"],
  ],
  [
    "an array that grows",
    "const a = [1, 2]; let s = 0; for (const x of a) { if (a.length < 9) a.push(x + 1); s = s * 2 + x; } return s;",
    ["[1, 2]"],
  ],
  [
    "one that shrinks",
    "const a = [1, 2, 3, 4]; let s = 0; for (const x of a) { a.pop(); s += x; } return s;",
    ["[1, 2, 3, 4]"],
  ],
  [
    "one with a last element far away",
    "const a = [1, 2]; a[9000000] = 3; let n = 0; for (const x of a) if (n++ > 5) return show(x) + a.length;",
    ["[1, 2]"],
  ],
  [
    "a variable that gets another array",
    "let a = [1, 2]; let s = 0; for (const x of a) { a = [7]; s += x + a[0]; } return s;",
    ["[1, 2]", "[7]"],
  ],
  ["null", "const a = p.x > 5 ? [1] : null; return thrown(() => { for (const x of a) return x; });", ["[1]"]],
  ["undefined", "const a = p.x > 5 ? [1] : undefined; return thrown(() => { for (const x of a) return x; });", ["[1]"]],
  [
    "closures over the variable",
    "const fs = []; for (const x of [1, 2]) fs.push(() => x); return fs[0]() + fs[1]() * 10;",
    ["[1, 2]"],
  ],
  ["a head that is a property", "for (p.y of [5, 6]); return p.y;", ["[5, 6]"]],
  [
    "jumps",
    "let s = 0; q: for (const x of [1, 2, 3]) for (const y of [4, 5]) { if (y === 5) continue q; if (x === 3) break q; s += x * y; } return s;",
    ["[1, 2, 3]", "[4, 5]"],
  ],
];

const COUNTED: readonly Program[] = [
  [
    "`Array` behind something that has an effect",
    "let n = 0; const A = () => (n++, Array); const a = A().from({ length: 2 }, (_, i) => i); const b = new (n++, Array)(3); return a[1] + b.length + n;",
    [],
  ],
  [
    "another name for `Array` before it has its value",
    "const f = () => { const a = A.from({ length: 2 }, (_, i) => i); return a[1]; }; const g = () => new A(3).length; const early = thrown(f) + thrown(g); const A = Array; return early;",
    [],
  ],
  [
    "numbers",
    "return all(Array.from({ length: 4 }, (_, i) => i * i));",
    ["Array.from({ length: 4 }, (_, i) => i * i)"],
  ],
  [
    "undefined as the element",
    "return all(Array.from({ length: 2 }, (u, i) => (u === undefined ? i : -1)));",
    ["Array.from({ length: 2 }, (u, i) => (u === undefined ? i : -1))"],
  ],
  ["no function", "return all(Array.from({ length: 2 }));", ["Array.from({ length: 2 })"]],
  [
    "lengths that are none",
    "const f = (n) => Array.from({ length: n }, (_, i) => i).length; return [f(2.9), f(-3), f(NaN), thrown(() => f(4294967296)), thrown(() => f(1 / 0))].join();",
    ["Array.from({ length: n }, (_, i) => i)"],
  ],
  [
    "a function that throws",
    "let n = 0; return thrown(() => Array.from({ length: 5 }, (_, i) => { if (i === 3) throw 'x' + n; n++; return i; })[0]);",
    ["Array.from({ length: 5 }, (_, i) => { if (i === 3) throw 'x' + n; n++; return i; })"],
  ],
  [
    "arrays in it",
    "const a = Array.from({ length: 3 }, (_, i) => [i]); a[1][0] = 9; return a[1][0] + a[0][0];",
    ["Array.from({ length: 3 }, (_, i) => [i])", "[i]"],
  ],
  [
    "instances",
    "let s = 0; for (const q of Array.from({ length: 3 }, (_, i) => new P(i, 1))) s += q.x + q.y; return s;",
    ["Array.from({ length: 3 }, (_, i) => new P(i, 1))"],
  ],
  ["a built-in function", "return all(Array.from({ length: 2 }, Number));", ["Array.from({ length: 2 }, Number)"]],
  [
    "the order of the parts",
    "let s = ''; Array.from({ length: ((s += 'l'), 2) }, ((s += 'f'), (_, i) => (s += i))); return s;",
    ["Array.from({ length: ((s += 'l'), 2) }, ((s += 'f'), (_, i) => (s += i)))"],
  ],
  [
    "`this` for the function",
    "return all(Array.from({ length: 2 }, function (_, i) { return this.k + i; }, { k: 5 }));",
    [],
  ],
  ["more than a length", "return all(Array.from({ length: 2, 0: 5 }));", []],
  [
    "a class of its own",
    "class Q extends Array {} const a = Q.from({ length: 2 }, (_, i) => i); return (a instanceof Q) + show(a[1]);",
    [],
  ],
];

const MAPPED: readonly Program[] = [
  [
    "numbers",
    "const a = [1, 2]; const b = a.map((x) => x * 2); b[0] = 7; return all(a) + all(b);",
    ["[1, 2]", "a.map((x) => x * 2)"],
  ],
  ["another type", "return [1, 2].map((x) => x.toFixed(1)).join(', ');", ["[1, 2]", "[1, 2].map((x) => x.toFixed(1))"]],
  [
    "the index and the array",
    "return all([5, 6, 7].map((x, i, a) => a[a.length - 1 - i] * i));",
    ["[5, 6, 7]", "[5, 6, 7].map((x, i, a) => a[a.length - 1 - i] * i)"],
  ],
  [
    "one after the other",
    "return all([1, 2].map((x) => x + 1).map((x) => x * x));",
    ["[1, 2]", "[1, 2].map((x) => x + 1)", "[1, 2].map((x) => x + 1).map((x) => x * x)"],
  ],
  [
    "an array that grows",
    "return all([5, 6].map((x, _, a) => a.push(x)));",
    ["[5, 6]", "[5, 6].map((x, _, a) => a.push(x))"],
  ],
  [
    "one that shrinks",
    "let n = 0; const b = [5, 6, 7].map((x, _, a) => (a.pop(), n++)); return n + '' + b.length + (2 in b);",
    [],
  ],
  [
    "one that gets shorter",
    "let n = 0; const a = [5, 6, 7]; const b = a.map(() => (a.length = 1, n++)); return n + '' + b.length;",
    [],
  ],
  ["holes", "let n = 0; const b = [5, , 7].map(() => n++); return n + '' + b.length;", []],
  [
    "undefined",
    "let n = 0; const b = [5, undefined, 7].map(() => n++); return n + '' + b.length;",
    ["[5, undefined, 7]", "[5, undefined, 7].map(() => n++)"],
  ],
  ["holes that a store leaves", "let n = 0; const a = [5]; a[3] = 1; a.map(() => n++); return n;", []],
  ["a built-in function", "return ['1', '2'].map(Number).join();", []],
  ["`this` for the function", "return [1, 2].map(function (x) { return this.k * x; }, { k: 3 }).join();", []],
  [
    "an array that the function keeps",
    "let k; const a = [1, 2]; a.map((x, _, b) => { k = b; return x; }); k.push(9); return a.length + k[2];",
    ["[1, 2]", "a.map((x, _, b) => { k = b; return x; })"],
  ],
  ["all arguments", "return [1, 2].map(function () { return arguments[2].length; }).join();", []],
  ["null", "const a = p.x > 5 ? [1] : null; return thrown(() => a.map((x) => x)[0]);", ["[1]", "a.map((x) => x)"]],
];

/** Programs of their own, since what they change holds for every array. */
const PATCHED: readonly Program[] = [
  [
    "a species",
    "Object.defineProperty(Array, Symbol.species, { value: function (n) { return { mine: n }; } }); return [1, 2].map((x) => x).mine;",
    [],
  ],
  [
    "another constructor",
    "Array.prototype.constructor = function () { return { mine: 1 }; }; return show([1, 2].map((x) => x).mine);",
    [],
  ],
  ["another `map`", "Array.prototype.map = () => [42]; return [1, 2].map((x) => x)[0];", []],
  ["another `from`", "Array.from = () => [42]; return Array.from({ length: 2 }, (_, i) => i)[0];", []],
  [
    "objects that can be iterated",
    "Object.prototype[Symbol.iterator] = function* () { yield 8; }; return Array.from({ length: 2 }, (_, i) => i)[0];",
    [],
  ],
  [
    "another iterator",
    "Array.prototype[Symbol.iterator] = function* () { yield 8; }; for (const x of [1, 2]) return x;",
    [],
  ],
];

/** One for each program, since the arrays that meet at a loop have to be of one kind. */
const all = (id: number): string =>
  `function all${id}(a) { let s = ""; for (const x of a) s += show(x) + ","; return s + a.length; }`;

const programOf = (programs: readonly Program[]): string =>
  `${POINT}${SHOW} ${programs.map(([, body], id) => `${all(id)} function f${id}() { ${body.replaceAll("all(", `all${id}(`)} }`).join("\n")}
  function test() { return [p.who(), ${programs.map((_, id) => `show(f${id}())`).join(", ")}].join("\\n"); }`;

async function check(programs: readonly Program[]): Promise<void> {
  const source = programOf(programs);
  const { makers, wrong } = checkArrays(`${source}\ntest();`);
  const ofTest = (text: string): boolean => !text.startsWith("[p.who()");
  expect({ wrong, makers: makers.filter(ofTest).sort() }).toEqual({
    wrong: [],
    makers: programs.flatMap(([, , proven]) => proven).sort(),
  });
  for (const target of ["standalone", "linear"])
    expect((await run(source, "real", { target })).answer.split("\n")).toEqual(engineAnswerOf(source).split("\n"));
}

describe("#9848 proven arrays", { timeout: 120_000 }, () => {
  it("are read in turn by `for-of`", () => check(LOOPS));
  it("are made by `Array.from` with a length", () => check(COUNTED));
  it("are mapped and made by `map`", () => check(MAPPED));
  it.each(PATCHED)("are no more than that beside %s", (...program) => check([program]));
  it.each(["Array.from.call(Uint8Array, ", "Array.from.bind(Uint8Array)("])(
    "count as converted by %s",
    async (call) => {
      const { wrong } =
        await checkClaims(`class K { constructor() { this.n = 1; } valueOf() { this.n = "q"; return 5; } }
      const k = new K(); try { ${call}{ length: 1 }, () => k); } catch {} const n = k.n;`);
      expect(wrong).toEqual([]);
    },
  );
});
