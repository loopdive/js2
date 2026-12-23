// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8378 — what a numeric operator answers and what its result is stored in are one decision, in a program that holds a
// BigInt. Every kind of storage takes the results over every kind of operand, once as Numbers and once as BigInts, and
// answers like node.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

type Literal = (value: number) => string;
const number: Literal = (value) => `${value}`;
const bigInt: Literal = (value) => `${value}n`;

const head = (n: Literal): string =>
  `var out = String(1n) + " "; function put(v) { out += typeof v + String(v) + " "; }\n` +
  `function id(x) { return x; } function area(a, b) { return a * b; }\n` +
  `class Box { constructor(w) { this.w = w; } get dbl() { return this.w + this.w; } }\n` +
  `var G = ${n(5)}, box = new Box(${n(3)}), obj = { v: ${n(4)} }, arr = [${n(6)}, ${n(7)}], str = "abcd";\n`;

const OPERANDS = ["p", "area(p, q)", "box.w", "box.dbl", "obj.v", "G", "k++", "arr[1]"];

/** Stores and reports `e`, an expression over the operands `p`, `q` and `k`; `i` makes the names of one use unique. */
type Storage = (e: string, i: number, n: Literal) => string;
type Body = (e: string, zero: string) => string;
const inFunction =
  (body: Body): Storage =>
  (e, i, n) =>
    `function f${i}(p, q) { let k = ${n(2)}; ${body(e, n(0))} } put(f${i}(${n(9)}, ${n(2)}));`;
const inMethod =
  (body: Body): Storage =>
  (e, i, n) =>
    `class A${i} { constructor() { this.s = ${n(0)}; } set(p, q) { let k = ${n(2)}; ${body(e, n(0))} } }\n` +
    `put(new A${i}().set(${n(9)}, ${n(2)}));`;

const STORAGES: Record<string, Storage> = {
  "a local": inFunction((e, zero) => `let s = ${zero}; s = ${e}; return s;`),
  "a local without initializer": inFunction((e) => `var s; s = ${e}; return s;`),
  "a compound assignment": inFunction((e, zero) => `let s = ${zero}; for (let i = 0; i < 3; i++) s += ${e}; return s;`),
  "a class field": inMethod((e) => `this.s = ${e}; return this.s;`),
  "an operator over a class field": inMethod((e, zero) => `this.s = ${e}; let r = ${zero}; r = this.s - q; return r;`),
  "a property": inFunction((e, zero) => `let o = { s: ${zero} }; o.s = ${e}; let r = ${zero}; r = o.s - q; return r;`),
  "a top-level let": (e, i, n) => `let s${i} = ${n(0)}; s${i} = ${e}; put(s${i});`,
  "a top-level let of a function's result": (e, i, n) =>
    `function f${i}(p, q) { let k = ${n(2)}; return ${e}; } let s${i} = ${n(0)}; s${i} = f${i}(${n(9)}, ${n(2)}); put(s${i});`,
  "a top-level let without initializer": (e, i) => `let s${i}; s${i} = ${e}; put(s${i});`,
  "a top-level const": (e, i) => `const s${i} = ${e}; put(s${i});`,
  "a top-level var": (e, i, n) => `var s${i} = ${n(0)}; s${i} = ${e}; put(s${i});`,
  "a chained assignment": (e, i) => `let u${i}, v${i}; u${i} = v${i} = ${e}; put(u${i}); put(v${i});`,
};

/** Every operand once: a subtraction and a negation in turn, which ask the operand by a binary and a unary operator. */
const uses = (name: string, n: Literal, operands: readonly string[], from = 0): string[] =>
  operands.map((operand, i) => STORAGES[name]!(i % 2 === 0 ? `${operand} - q` : `-(${operand})`, from + i, n));

/** The uses of several storages in one program, since a program costs more to compile than what a storage adds. */
const program = (n: Literal, parts: readonly (readonly [name: string, operands: readonly string[]])[]): string =>
  `${head(n)}let p = id(${n(9)}), q = id(${n(2)}), k = ${n(2)};\n` +
  parts.flatMap(([name, operands], part) => uses(name, n, operands, part * 10)).join("\n");

const names = Object.keys(STORAGES);
const GROUPS = [names.slice(0, 4), names.slice(4, 8), names.slice(8)].map((group) => ({ group, of: group.join(", ") }));

describe("#8378 — a numeric operator's result is stored as what it answers", () => {
  it.each(GROUPS)("Numbers beside a BigInt: $of", async ({ group }) => {
    const operands = [...OPERANDS, "str.length"];
    const parts = group.map((name) => [name, operands] as const);
    await agreesWithNode(program(number, parts), false, runnerOptions());
  });
  it.each(GROUPS)("BigInts: $of", async ({ group }) => {
    const parts = group.map((name) => [name, OPERANDS] as const);
    await agreesWithNode(program(bigInt, parts), false, runnerOptions());
  });
});

const COMPOUNDS = ["+", "-", "*", "/", "%", "**", "&", "|", "^", "<<", ">>", ">>>"];

/** `s <operator>= e` for a Number `s` in every kind of storage; `e` rotates over what answers the dynamic value. */
const COMPOUND_STORAGES: Record<string, Storage> = {
  ...Object.fromEntries(
    Object.entries({
      "a local": (e) => `let s = 7; s ${e}; return s;`,
      "a local, as a value": (e) => `let s = 7; const r = (s ${e}) + 1; return r + s;`,
      "a captured local": (e) => `let s = 7; const g = () => { s ${e}; }; g(); g(); return s;`,
      "a property": (e) => `const o = { s: 7 }; o.s ${e}; return o.s;`,
      "an element": (e) => `const a = [7]; a[0] ${e}; return a[0];`,
    } satisfies Record<string, (e: string) => string>).map(([name, body]) => [name, inFunction(body)]),
  ),
  "a class field": inMethod((e) => `this.s = 7; this.s ${e}; return this.s;`),
  "a top-level let": (e, i) => `let s${i} = 7; s${i} ${e}; put(s${i});`,
  "a top-level var": (e, i) => `var s${i} = 7; s${i} ${e}; put(s${i});`,
};

describe("#8378 — a compound assignment to a Number converts a dynamic right side as the plain form does", () => {
  it.each(Object.keys(COMPOUND_STORAGES))("Numbers beside a BigInt: %s", async (name) => {
    const right = ["area(p, q) - 15", "p - 6", "-(-q)", "box.w - 1"];
    const steps = COMPOUNDS.map((op, i) => COMPOUND_STORAGES[name]!(`${op}= ${right[i % right.length]}`, i, number));
    await agreesWithNode(
      `${head(number)}let p = id(9), q = id(2), k = 2;\n${steps.join("\n")}`,
      false,
      runnerOptions(),
    );
  });

  it("reads the slot, then the right side, then converts it; a BigInt is a TypeError and leaves the slot", async () => {
    const steps = COMPOUNDS.filter((op) => op !== "+").map(
      (op, i) => `function f${i}(v, w) { let s = 7;
  try { s ${op}= (out += "r", v) * w; } catch (e) { out += e.name; } return s; }
put(f${i}(2, 1)); put(f${i}({ valueOf() { out += "v"; return 2; } }, 1)); put(f${i}(BigInt(2), BigInt(1)));`,
    );
    await agreesWithNode(head(number) + steps.join("\n"), false, runnerOptions());
  });
});

it("#8378 — a local takes what a function value answers, by every compound operator and without a BigInt", async () => {
  const steps = COMPOUNDS.map(
    (op, i) => `function f${i}() { function g() { return 3; } let r = 7; r ${op}= g(); return r; } put(f${i}());`,
  );
  await agreesWithNode(
    `var out = ""; function put(v) { out += typeof v + v + " "; }\n${steps.join("\n")}
var held = { v: 1 }; held.v = "s"; function text() { const g = () => held.v; let r = 0; r += g(); return r; } put(text());
function plain(n) { function sq(x) { return x * x; } let r = 0; for (let i = 0; i < n; i++) r = r + sq(i); return r; }
put(plain(5));`,
    false,
    runnerOptions(),
  );
});

it("#8378 — a member the library declares a number is not trusted where it may answer a BigInt", async () => {
  await agreesWithNode(
    `${head(number)}function own(a, b) { const c = a * b; return c.valueOf() - c; } put(own(2n, 3n));
function negated(a, b) { const c = a * b; return -c.valueOf(); } put(negated(2n, 3n));
Math.abs = function (x) { return 7n; }; function patched() { return Math.abs(1) * Math.abs(2); } put(patched());
function defaulted(s = "") { return s.length * s.length; } put(defaulted("abc")); put(defaulted({ length: 2n }));
function called(s = "") { return -s.indexOf("c"); } put(called("abc")); put(called({ indexOf() { return 2n; } }));`,
    false,
    runnerOptions(),
    freshRealmOut,
  );
});

/** Shapes a review found aborting, as Numbers beside a BigInt; each has names of its own. */
const REVIEWED = [
  "class C { constructor() { this.n = 0; } take(v) { this.n = this.n - v; return this.n; } }",
  "var c = new C(); c.take(id(2)); put(c.take(id(3)));",
  "class D { constructor(w) { this.w = w; } get area() { return this.w * this.w; } }",
  "function getter(d) { let s = 0; s = d.area - 1; return s; } put(getter(new D(4)));",
  "function mutated(a, b) { let o = { t: 0 }; for (let i = 0; i < 3; i++) o.t = o.t + a * b; return o.t - a; }",
  "put(mutated(2, 3)); let u; u = id(3) * id(4); put(u); u = u - 1; put(u);",
  "let a = 0, b = 0; a = b = id(3) * id(4); put(a); put(b);",
  "function chained(x) { let c = 0, d = 0; c = d = x * x; return c - d; } put(chained(5));",
].join("\n");

it("#8378 — review: a field, a getter, a mutated object, a late initializer and a chained assignment", async () => {
  await agreesWithNode(head(number) + REVIEWED, false, runnerOptions());
});

it("#8378 — a BigInt that only arrives at run time beside a Number is a TypeError the program can catch", async () => {
  const mixes = ["^", "&", "|", "<<", ">>", ">>>", "-", "*", "/", "%"].flatMap((operator, i) => [
    `function left${i}(v) { let s = 1; s = s ${operator} v; return s; } attempt(left${i});`,
    `function right${i}(v) { let s = 1; let r = v ${operator} s; return r; } attempt(right${i});`,
  ]);
  await agreesWithNode(
    `var out = ""; function attempt(f) { out += f(2) + " ";
  try { out += f(BigInt(3)); } catch (e) { out += e.name; } out += " "; }\n${mixes.join("\n")}`,
    false,
    runnerOptions(),
  );
});

it("#8378 — review: a top-level let that a function writes is no int32 to a bitwise operator", async () => {
  await agreesWithNode(
    `var out = ""; let h = 0, m = 1, big = 0, twice = 0; const cell = { v: 3n };
function mul(x, y) { h = x * y; } function far() { big = 4294967297; }
mul(6, 3); m |= h; out += (h | 0) + "," + (h & 7) + "," + (h >>> 1) + "," + m; far(); out += "," + (big | 0) + "," + (big >>> 0);
mul(3n, 2n); try { out += h | 0; } catch (e) { out += e.name; }
twice = cell.v | cell.v; try { out += twice | 0; } catch (e) { out += e.name; }`,
    false,
    runnerOptions(),
  );
});

it("#8378 — a function's write past int32 wraps at a top-level read, in a program without a BigInt", async () => {
  await agreesWithNode(
    `var out = ""; let h = 0; function far() { h = 1e10; } far(); out += (h | 0) + "," + (h & 255) + "," + (h >>> 0);`,
    false,
    runnerOptions(),
  );
});

it("#8378 — review: a replaced String method may answer a BigInt", async () => {
  await agreesWithNode(
    `var out = ""; const search = String.prototype.search, code = String.prototype.charCodeAt;
try {
  String.prototype.search = function () { return 3n; }; String.prototype.charCodeAt = String.prototype.search;
  out += ("abc".search("b") < 4) + "," + -"abc".charCodeAt(0) + "," + "abc".charCodeAt(0) * "abc".charCodeAt(1);
  out += "," + Number("abc".charCodeAt(0));
} finally { String.prototype.search = search; String.prototype.charCodeAt = code; }`,
    false,
    runnerOptions(),
  );
});
