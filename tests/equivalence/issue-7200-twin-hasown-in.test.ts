// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7200 — `class A { a = 1 }` and `class B { b = 1 }` are "twins": distinct
// classes whose WasmGC structs canonicalise to ONE type, so the closed-struct
// own-property arms (`fillClosedStructHasOwnArms`) answered for the wrong
// class — `new B().hasOwnProperty("a")` and `"a" in new B()` were both true.
// #7158 gave the enumeration arms a nominal `__tag` guard; the own-property
// arms (`__hasOwnProperty`, `__object_hasOwn`, `__propertyIsEnumerable`,
// `__extern_has`) now share it. `Object.getOwnPropertyDescriptor` on an `any`
// receiver reads through `__hasOwnProperty`, so it is fixed with them. Each
// row is diffed against native JS.
import { describe } from "vitest";
import { programsAgreeWithNode, runPrograms } from "../helpers/rows-in-one-module.js";

const AB = `class A { a = 1 }\nclass B { b = 1 }`;
/** `o` is a `B`, `p` an `A`; `expr` is an array of answers. */
const overAB = (expr: string): string =>
  `${AB}\nfunction run(): string { const o: any = new B(); const p: any = new A(); return ${expr}.join(); }`;
/** Every instance in `news` answers `expr` (over `o`). */
const overEach = (decls: string, news: string, expr: string): string =>
  `${decls}\nfunction run(): string { const xs: any[] = [${news}]; let s = ""; for (const o of xs) s += ${expr}.join() + ";"; return s; }`;

const ROWS: [string, string][] = [
  [
    "issue repro: hasOwnProperty and in",
    overAB(`[o.hasOwnProperty("a"), "a" in o, p.hasOwnProperty("a"), "a" in p, o.hasOwnProperty("b"), "b" in o]`),
  ],
  [
    "Object.hasOwn",
    overAB(`[Object.hasOwn(o, "a"), Object.hasOwn(o, "b"), Object.hasOwn(p, "a"), Object.hasOwn(p, "b")]`),
  ],
  [
    "Object.prototype.hasOwnProperty.call",
    overAB(`[Object.prototype.hasOwnProperty.call(o, "a"), Object.prototype.hasOwnProperty.call(p, "a")]`),
  ],
  [
    "propertyIsEnumerable",
    overAB(`[o.propertyIsEnumerable("a"), o.propertyIsEnumerable("b"), p.propertyIsEnumerable("a")]`),
  ],
  [
    "getOwnPropertyDescriptor",
    overAB(
      `[Object.getOwnPropertyDescriptor(o, "a") === undefined, Object.getOwnPropertyDescriptor(o, "b") !== undefined, Object.getOwnPropertyDescriptor(p, "a") !== undefined]`,
    ),
  ],
  [
    "subclass pairs: own versus inherited fields",
    overEach(
      `${AB}\nclass C extends A { c = 2 }\nclass D extends B { d = 2 }`,
      "new A(), new B(), new C(), new D()",
      `[o.hasOwnProperty("a"), "a" in o, o.hasOwnProperty("b"), "b" in o, o.hasOwnProperty("c"), "c" in o, Object.hasOwn(o, "d")]`,
    ),
  ],
  [
    "inherited Object.prototype members stay visible to in",
    overAB(`["toString" in o, "a" in o, "hasOwnProperty" in p, o.hasOwnProperty("toString")]`),
  ],
  [
    "delete",
    `${AB}\nfunction run(): string { const o: any = new B(); const p: any = new A(); delete p.a; delete o.b; return [o.hasOwnProperty("a"), "a" in o, p.hasOwnProperty("a"), "a" in p, "b" in o].join(); }`,
  ],
  [
    "expando on a non-twin name",
    `${AB}\nfunction run(): string { const o: any = new B(); o.z = 5; return [o.hasOwnProperty("z"), "z" in o, o.hasOwnProperty("a"), "a" in o].join(); }`,
  ],
  [
    "nested twins (#7199 shape)",
    overEach(
      `class P { p = 1 }\nclass Q { q = 1 }\nclass A { a: P = new P() }\nclass B { b: Q = new Q() }`,
      "new A(), new B(), new P(), new Q()",
      `[o.hasOwnProperty("a"), "a" in o, "b" in o, "p" in o, Object.hasOwn(o, "q")]`,
    ),
  ],
  [
    "self-recursive twins",
    overEach(
      `class A { v = 1; a: A | null = null }\nclass B { w = 2; b: B | null = null }`,
      "new A(), new B()",
      `["a" in o, "b" in o, "v" in o, o.hasOwnProperty("w")]`,
    ),
  ],
  [
    "Proxy over a twin class instance",
    `${AB}\nfunction run(): string { const o: any = new Proxy(new B(), {}); return ["a" in o, "b" in o, Object.hasOwn(o, "a")].join(); }`,
  ],
  [
    "control: classes with distinct layouts",
    overEach(
      `class A { a = 1 }\nclass B { b = "x" }`,
      "new A(), new B()",
      `[o.hasOwnProperty("a"), "a" in o, "b" in o, Object.hasOwn(o, "b")]`,
    ),
  ],
];

describe("#7200 own-property lookup respects twin-layout class tags", () => {
  programsAgreeWithNode(runPrograms(Object.fromEntries(ROWS)));
});
