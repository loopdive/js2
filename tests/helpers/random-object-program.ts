// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9022) Random functions that read, write and build objects at places that first see one form of object and then
// others: another key order, a class, an accessor, an inherited key, a deleted key, a value of another type.

import { seededPick } from "./seeded-pick.js";

const KEYS = ["a", "b", "c", "d"];
const VALUES = ["i", "i * 3 - 4", "0.5", "-0", "NaN", "2147483647", '"text"', "i > 1", "null", "undefined"];
const DIVISORS = ["3", "-7", "0", "2.5", "i", "4294967296"];

/** Each makes an object of its own form from a number `v`. */
const FORMS = [
  "{ a: v, b: v + 1, c: 2, d: 3 }",
  "{ d: 1, c: v, b: v, a: 4 }",
  "{ a: v }",
  '{ a: "x" + v, b: v / 2, c: true, d: null }',
  "new Point(v, 3)",
  "new Mark(v)",
  "new Pair(v, 5)",
  "new Triple(v, 6)",
  "{ get a() { calls++; return v; }, set a(x) { calls += 2; }, b: v }",
  "Object.create({ a: v, b: 7 })",
  "Object.freeze({ a: v, b: 8 })",
  "[v, 9]",
  'boxed(new String("text"), v)',
  "boxed(new Number(v), v)",
  "boxed(new Boolean(true), v)",
];

/** What turns an object into another form once a place has seen it. */
const CHANGES = [
  "delete o.KEY;",
  'Object.defineProperty(o, "KEY", { get() { calls++; return 11; }, configurable: true });',
  'Object.defineProperty(o, "KEY", { value: 12, writable: false, configurable: true });',
  "Object.setPrototypeOf(o, { KEY: 13 });",
  "Pair.prototype.KEY = i;",
  "Point.prototype.KEY = i;",
  "Object.prototype.KEY = i;",
  "o.e = i;",
];

export const OBJECT_PROGRAM_HELPERS = `"use strict";
let calls = 0;
function Point(a, b) { this.a = a; this.b = b; }
function Mark(n) { this.a = 4; this.b = "m"; this.c = false; this.d = n; }
function reset() {
  calls = 0;
  for (const holder of [Object, Point, Pair]) for (const key of ["a", "b", "c", "d"]) delete holder.prototype[key];
}
class Pair { constructor(a, b) { this.a = a; this.b = b; } }
class Triple extends Pair { constructor(a, b) { super(a, b); this.c = a; } }
function store(o, x, y) { o.a = x; o.b = y; }
function boxed(o, v) { o.a = v; o.d = 5; return o; }
function replace(o, x, y) { const before = o.a; o.a = x; o.c = y; return before; }
function text(v) { return typeof v + (v === 0 && 1 / v < 0 ? "-0" : String(v)); }
function code(h, v) { const s = text(v); for (let j = 0; j < s.length; j++) h = (h * 31 + s.charCodeAt(j)) % 1000003; return h; }
`;

/** The function `name` of `seed`. */
export function randomObjectFunction(name: string, seed: number): string {
  const pick = seededPick(seed);
  const key = (): string => pick(KEYS);
  const value = (): string => pick([pick(VALUES), `o.${key()}`]);
  const other = (used: string): string => pick(KEYS.filter((name) => name !== used));
  const step = (): string =>
    pick<() => string>([
      () => `see(o.${key()});`,
      () => `see(o.${key()} % ${pick(DIVISORS)});`,
      () => `o.${key()} = ${value()};`,
      () => `o.${key()} += ${pick(["1", "0.5", '"s"'])};`,
      () => `store(o, ${value()}, ${value()});`,
      () => `see(replace(o, ${value()}, ${value()}));`,
      () => `for (let j = 0; j < list.length; j++) see(list[j].${key()});`,
      () => {
        const [first, from] = [key(), key()];
        return `{ const before = o.${first}; o.${first} = ${value()}; o.${other(first)} = i; see(before + o.${from}); }`;
      },
      () => `o.w = o.a; o.x = o.b; o.y = o.c; o.z = o.d; see(o.w); see(o.z);`,
      () => `{ const made = {}; made.a = ${value()}; made.b = ${value()}; made.c = i; see(made.a); see(made.c); }`,
      () => `if (i === ${pick([1, 3, 5])}) { ${pick(CHANGES).replace("KEY", key())} }`,
      () => `list.push(${pick(["o", "list[0]"])}); see(list.${pick(["pop", "shift"])}()?.${key()});`,
      () => `if (i === ${pick([2, 4])}) list[i % list.length] = ${pick(FORMS).replaceAll(/\bv\b/g, "i")};`,
    ])();
  const steps = Array.from({ length: pick([3, 4, 5, 6]) }, step);
  // A place sees the first form at least twice before another one.
  const form = pick(FORMS);
  const forms = [form, form, pick([form, pick(FORMS)]), pick(FORMS)].map((made) => made.replaceAll(/\bv\b/g, "2"));
  return `export function ${name}() {
  let h = 7;
  const see = (v) => { h = code(h, v); };
  const list = [${forms.join(", ")}];
  for (let i = 0; i < 12; i++) {
    const o = list[i % list.length];
    ${steps.map((made) => `try { ${made} } catch (e) { see(e instanceof TypeError); }`).join("\n    ")}
  }
  for (const o of list) see(Object.keys(o).join());
  see(calls);
  reset();
  return h;
}
`;
}
