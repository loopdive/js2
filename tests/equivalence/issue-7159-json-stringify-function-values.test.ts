// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7159: `JSON.stringify` of functions and classes: no text at the top, no property in an object, `null` in an array.
import { type Row, rowsAgreeWithNode } from "../helpers/rows-in-one-module.js";

const ISSUE_ROWS: Row[] = [
  ["class with a private field, property", `class C { #x = 1 } return JSON.stringify({ a: C });`],
  ["class with a private field, array", `class C { #x = 1 } return JSON.stringify([C]);`],
  ["class with only public fields", `class C { y = 2 } return JSON.stringify({ a: C }) + "|" + JSON.stringify([C]);`],
  [
    "class property next to instances",
    `class C { y = 2 } return JSON.stringify({ a: C, b: new C(), c: [new C(), C] });`,
  ],
  [
    "nested callables next to an instance",
    `class C { y = 2 } function f() { return 1; } return JSON.stringify({ x: [C, { f: f, z: [f, new C()] }], w: { g: () => 0 } });`,
  ],
  ["replacer function", `class C { y = 2 } return JSON.stringify({ a: C, b: 1 }, (k: string, v: any) => v);`],
  ["indent", `class C { y = 2 } return JSON.stringify({ a: C, b: [C, 1] }, null, 2);`],
  [
    "toJSON on the class prototype",
    `class C { y = 2; toJSON() { return "c"; } } return JSON.stringify([C, new C()]) + JSON.stringify({ a: C });`,
  ],
];

// §25.5.2 order: toJSON (step 2) runs BEFORE the callable test (step 11), and
// the test then screens toJSON's RESULT. A class value's toJSON is its own
// static member, never the instance method.
const TO_JSON_ROWS: Row[] = [
  ["static toJSON, top level", `class C { static toJSON() { return "S"; } y = 1 } return JSON.stringify(C);`],
  [
    "static toJSON, property and array",
    `class C { static toJSON() { return "S"; } y = 1 } return JSON.stringify({ a: C, b: [C] });`,
  ],
  [
    "instance toJSON while the class value is serialised",
    `class C { toJSON() { return "I"; } y = 1 } return JSON.stringify({ c: C, d: [C], e: new C() });`,
  ],
  [
    "toJSON returning a class",
    `class C { y = 1 } const o = { toJSON() { return C; } }; return JSON.stringify({ a: o, b: [o] });`,
  ],
  [
    "toJSON returning a function",
    `function f() { return 1; } const o = { toJSON() { return f; } }; return JSON.stringify({ a: o, b: [o] });`,
  ],
  [
    "static toJSON returning a class",
    `class D { y = 2 } class C { static toJSON() { return D; } } return JSON.stringify({ a: C, b: [C] });`,
  ],
];

const FN_OWN_TO_JSON = `function f() { return 1; } (f as any).toJSON = () => "T"; return JSON.stringify({ a: f, b: [f] });`;

const TOP_LEVEL_ROWS: Row[] = [
  ["class with a private field, top level", `class C { #x = 1 } return JSON.stringify(C);`],
  ["class with only public fields, top level", `class C { y = 2 } return JSON.stringify(C);`],
  ["function, top level", `function f() { return 1; } return JSON.stringify(f);`],
  ["arrow, top level", `return JSON.stringify(() => 1);`],
  ["class, top level with indent", `class C { y = 2 } return JSON.stringify(C, null, 2);`],
];

// callable kind × position. `decl` declares the callable; `F` names it.
const KINDS: [string, string, string][] = [
  ["class", "class K { #p = 1; q = 2; }", "K"],
  ["function", "function fn() { return 1; }", "fn"],
  ["arrow", "const ar = (x: number) => x;", "ar"],
  ["method", "const o = { m() { return 1; } };", "o.m"],
  ["bound function", "function g() { return 1; } const bf = g.bind(null);", "bf"],
];
const POSITIONS: [string, (f: string) => string][] = [
  ["property", (f) => `JSON.stringify({ a: ${f}, b: 1 })`],
  ["array", (f) => `JSON.stringify([${f}, 1])`],
  ["nested", (f) => `JSON.stringify({ x: [{ v: ${f}, w: [${f}] }], y: [[${f}]] })`],
];

rowsAgreeWithNode(
  [
    ...ISSUE_ROWS,
    ...TO_JSON_ROWS,
    ["function with its own toJSON property", FN_OWN_TO_JSON],
    ...TOP_LEVEL_ROWS,
    ...KINDS.flatMap(([kind, decl, f]) =>
      POSITIONS.map(([pos, make]): Row => [`${kind} × ${pos}`, `${decl} return ${make(f)};`]),
    ),
  ],
  { compile: { skipSemanticDiagnostics: true } },
);
