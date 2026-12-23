// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the type view knows of objects, methods, built-ins and code outside the file. Each program runs too: a
// value of a type that the view does not name is a wrong claim.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { typeName, viewTypes } from "../scripts/lib/type-view/spots.mts";

/** The type of the last expression statement: of the elements, where it is an array literal. */
function typesAtEnd(source: string): string[] {
  const { spots } = viewTypes("source.js", source);
  const start = source.lastIndexOf("[");
  const asked = source
    .slice(start + 1, source.lastIndexOf("]"))
    .split(",")
    .map((name) => name.trim());
  return asked.map((name) => {
    const spot = spots.find(({ kind, node }) => kind === "expression" && node.pos >= start && node.getText() === name)!;
    if (spot.known.open) return `any, ${spot.known.open.reason}`;
    return typeName(spot.known, "expression") || "never";
  });
}

/** The values that the program ends with. */
const valuesAtEnd = (source: string): unknown[] => runInNewContext(source) as unknown[];

function isOf(value: unknown, types: string): boolean {
  if (types.startsWith("any,")) return true;
  const name = value === null ? "null" : Array.isArray(value) ? "any[]" : typeof value;
  if (types.split(" | ").includes(name)) return true;
  if (name === "function") return types.includes("Function");
  return name === "object" && /[A-Z]/.test(types);
}

const PROGRAMS: [what: string, source: string, types: string[]][] = [
  [
    "keeps the properties of different objects apart",
    "function make(v) { return { v }; } const a = { v: 1 }, b = { v: 's' }; const r = a.v, s = b.v; [r, s]",
    ["number", "string"],
  ],
  [
    "calls the method of the object at hand",
    `class A { m(x) { return x; } } class B { m(x) { return 's'; } }
     const r = new A().m(1), s = new B().m(true); [r, s]`,
    ["number", "string"],
  ],
  [
    "takes a field that every constructor stores as present",
    `function P(x) { this.x = x; if (x) this.y = x; }
     const p = new P(1), r = p.x, s = p.y; [r, s, p]`,
    ["number", "number | undefined", "P"],
  ],
  [
    "inherits methods and runs accessors",
    `class A { get size() { return this.n; } set size(v) { this.n = v; } }
     class B extends A { constructor() { super(); this.n = 1; } }
     const b = new B(); b.size = 's'; const r = b.size; [r]`,
    ["number | string | undefined"],
  ],
  [
    "copies what for-in and Object.assign step through",
    `var from = { a: 1, b: 's' }, to = {}; for (var k in from) to[k] = from[k];
     var other = Object.assign({}, from), r = to.a, s = other.b; [r, s]`,
    ["number | undefined", "string | undefined"],
  ],
  [
    "calls back from built-ins",
    `const r = [1, 2].map((v) => String(v)), s = [1].reduce((a, b) => a + b, 's'), t = r[0]; [r, s, t]`,
    ["any[]", "string", "string | undefined"],
  ],
  [
    "moves the elements of an array",
    `var x = []; x[0] = true; x[1] = 's'; x.reverse(); const r = x[0]; [r]`,
    ["boolean | string | undefined"],
  ],
  [
    "iterates with an iterator of the file",
    `var it = { [Symbol.iterator]() { return { next() { return { done: n++ > 1, value: n }; } }; } }, n = 0, r;
     for (const v of it) r = v; [r]`,
    ["number | undefined"],
  ],
  [
    "finds the method of a string argument",
    `var by = { [Symbol.split]() { return 1; } }, r = 'a b'.split(by), s = 'a b'.split(' '); [r, s]`,
    ["any[] | number", "any[]"],
  ],
  [
    "lets arguments write a parameter",
    `function f(p) { arguments[0] = 's'; return p; } const r = f(1); [r]`,
    ["number | string | undefined"],
  ],
  [
    "sees what a thrown value is",
    `var r; try { throw 1; } catch (e) { r = typeof e === 'number' ? e : 0; } [r]`,
    ["Error | number | undefined"],
  ],
  [
    "keeps `this` of a method that is taken off its object",
    `"use strict"; const o = { m() { return this; } }, loose = o.m, r = loose(), s = o.m(); [r, s]`,
    ["Record<string, any> | undefined", "Record<string, any> | undefined"],
  ],
  ["binds", `function f(a, b) { return b; } var g = f.bind(null, 1), r = g('s'); [r]`, ["string"]],
  [
    "knows no value where code never arrives",
    `function f(x) { return x; } function g() { throw 1; } const r = 1; if (r > 1) r = g(); [r]`,
    ["number"],
  ],
];

describe("#8869 — the types of objects", () => {
  it.each(PROGRAMS)("%s", (_, source, types) => {
    expect(typesAtEnd(source)).toEqual(types);
    valuesAtEnd(source).forEach((value, index) => expect(isOf(value, types[index]!), `${index}`).toBe(true));
  });

  const declared = (source: string): Record<string, string> =>
    Object.fromEntries(
      viewTypes("source.js", source)
        .spots.filter(({ kind }) => kind === "parameter")
        .map(({ node, type }) => [node.getText(), type]),
    );

  it("tells a parameter that nothing reaches from one that is open", () => {
    expect(declared("function f(never) {} function g(one) {} g(1); export {};")).toEqual({
      never: "never",
      one: "number",
    });
  });

  it("lets code outside the file call what the file exports, with any value", () => {
    const source = "class A { m(b) {} } function own(c) {} const made = new A(); own(1);";
    expect(declared(`${source} export function start(a) { made.m(a); }`)).toEqual({ b: "any", c: "number", a: "any" });
    expect(declared(`${source} function start(a) { made.m(a); } start(1); export {};`)).toEqual({
      a: "number",
      b: "number",
      c: "number",
    });
  });
});
