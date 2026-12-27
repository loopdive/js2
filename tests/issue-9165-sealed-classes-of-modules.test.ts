// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9165: the modules of a program are analysed together, so instances that they hand to each other are structs too. */
import { describe, it } from "vitest";
import { checkModules } from "./helpers/sealed-programs.js";

const POINT = `export class Point { constructor(x, y) { this.x = x; this.y = y; } sum() { return this.x + this.y; } }`;

type Row = readonly [title: string, modules: Readonly<Record<string, string>>, sealed: readonly string[]];

const rows: readonly Row[] = [
  [
    "a class that another module makes, extends and tests",
    {
      "point.mjs": POINT,
      "main.mjs": `import { Point as P } from "./point.mjs";
        class Far extends P { constructor(x) { super(x, 0.5); this.z = 1; } sum() { return this.x * 2; } }
        export function test() { var p = new P(1, 2), f = new Far(4), all = [p, f];
         return [p.sum(), f.sum(), f.y, all[1].sum(), f instanceof P, p instanceof Far, p.constructor === P].join(); }`,
    },
    ["Far", "Point"],
  ],
  [
    "a field that another module stores a string in",
    {
      "point.mjs": `${POINT} export function read(p) { return p.x + 1; }`,
      "main.mjs": `import { Point, read } from "./point.mjs";
        export function test() { var p = new Point(1, 2), first = read(p); p.x = "s"; return [first, read(p), p.sum()].join(); }`,
    },
    ["Point"],
  ],
  [
    "a method that another module replaces once instances exist",
    {
      "point.mjs": `${POINT} export var made = new Point(1, 2); export function ask() { return made.sum(); }`,
      "patch.mjs": `import { Point } from "./point.mjs"; export function patch() { Point.prototype.sum = function () { return -this.x; }; }`,
      "main.mjs": `import { ask } from "./point.mjs"; import { patch } from "./patch.mjs";
        export function test() { var first = ask(); patch(); return [first, ask()].join(); }`,
    },
    ["Point"],
  ],
  [
    "names under other names, through a module between and a default",
    {
      "point.mjs": `${POINT} export default class Other { constructor(a) { this.a = a; } }`,
      "between.mjs": `export { Point as Q, default as O } from "./point.mjs"; export * from "./more.mjs";`,
      "more.mjs": `class More { constructor(m) { this.m = m; } } export { More as M };`,
      "main.mjs": `import { Q, O, M } from "./between.mjs";
        export function test() { return [new Q(1, 2).sum(), new O("a").a, new M(null).m].join(); }`,
    },
    ["More", "Other", "Point"],
  ],
  [
    "two classes and two variables of one name",
    {
      "one.mjs": `var n = 1; class A { constructor() { this.v = n; } } export function one() { n++; return new A().v; }`,
      "two.mjs": `var n = "s"; class A { constructor() { this.v = n; } } export function two() { n += "t"; return new A().v; }`,
      "main.mjs": `import { one } from "./one.mjs"; import { two } from "./two.mjs";
        export function test() { return [one(), two(), one(), two()].join(); }`,
    },
    ["A", "A"],
  ],
  [
    "a class, a function and a variable named like a global that other modules use",
    {
      "own.mjs": `class Set { constructor(v) { this.size = v; } } function parseInt(x) { return "own" + x; } const Infinity = "s";
        export function own() { return [new Set("mine").size, parseInt("3"), Infinity].join(); }`,
      "main.mjs": `import { own } from "./own.mjs"; class B { constructor(v) { this.v = v; } }
        export function test() { return [new Set([1, 2]).size, new B(parseInt("12")).v + 1, new B(Infinity).v - 1, own()].join(); }`,
    },
    ["B", "Set"],
  ],
  [
    "an exported class named like a global, beside the global",
    {
      "own.mjs": `export class Map { constructor() { this.size = "mine"; this.n = 1; } get(k) { return this.n; } }`,
      "main.mjs": `import { Map as M } from "./own.mjs";
        export function test() { var g = new Map([["k", "v"]]), m = new M(); return [g.get("k"), g.size, m.size, m.get(1)].join(); }`,
    },
    ["Map"],
  ],
  [
    "a variable that its module changes, and constants",
    {
      "state.mjs": `export let last = null; export const SIZE = 4; export var late = SIZE * 2;
        export class Item { constructor(v) { this.v = v; last = this; } }`,
      "main.mjs": `import { last, Item, SIZE, late } from "./state.mjs"; const before = last;
        export function test() { new Item(SIZE); var a = last.v; new Item("x"); return [before === null, a, last.v, SIZE + late].join(); }`,
    },
    ["Item"],
  ],
  [
    "an import under another name, which is converted",
    {
      "state.mjs": `export class Item { constructor(v) { this.v = v; } toString() { return "item " + this.v; } } export const first = new Item(1);`,
      "main.mjs": `import { first, Item } from "./state.mjs"; const same = first;
        export function test() { return [same, new Item(2).v].join(); }`,
    },
    ["Item"],
  ],
  [
    "code at the top of the modules, one after the other",
    {
      "log.mjs": `export var log = []; export class Entry { constructor(t) { this.t = t; this.n = log.push(t); } }`,
      "a.mjs": `import { Entry } from "./log.mjs"; export var a = new Entry("a");`,
      "b.mjs": `import { a } from "./a.mjs"; import { Entry } from "./log.mjs"; export var b = new Entry(a.t + "b"); a.t = 5;`,
      "main.mjs": `import { b } from "./b.mjs"; import { a } from "./a.mjs"; import { log } from "./log.mjs";
        export function test() { return [log.join("-"), a.n, b.n, a.t + 1].join(); }`,
    },
    ["Entry"],
  ],
  [
    "a default that is the value of a constant, a class or a function",
    {
      "value.mjs": `import A from "./class.mjs"; const held = new A(1); export default held;`,
      "class.mjs": `class A { constructor(v) { this.v = v; } } export default A;`,
      "make.mjs": `import A from "./class.mjs"; function make(v) { return new A(v); } export default make;`,
      "main.mjs": `import held from "./value.mjs"; import make from "./make.mjs"; export function test() { var a = held.v; held.v = "s"; return [a, held.v, make(2).v].join(); }`,
    },
    ["A"],
  ],
  [
    "a default without a name, which any code can change",
    {
      "value.mjs": `class A { constructor(v) { this.v = v; } } class B { constructor() { this.w = 3; } } export function b() { return new B().w; } export default new A(1);`,
      "main.mjs": `import first, { b } from "./value.mjs"; export function test() { var v = first.v; first.v = "s"; return [v, first.v, b()].join(); }`,
    },
    ["B"],
  ],
  [
    "a namespace, which gives its exports to code that need not spell them",
    {
      "point.mjs": `${POINT} class Own { constructor(v) { this.v = v; } } export function own(v) { return new Own(v).v; }`,
      "main.mjs": `import * as shapes from "./point.mjs";
        export function test() { var key = "Point", p = new shapes[key](1, 2); p.x = "s"; return [p.sum(), shapes.own(3), Object.keys(shapes).length].join(); }`,
    },
    ["Own"],
  ],
  [
    "a namespace under a name",
    {
      "point.mjs": POINT,
      "between.mjs": `export * as shapes from "./point.mjs";`,
      "main.mjs": `import { shapes } from "./between.mjs"; export function test() { var p = new shapes.Point(1, 2); p.y = "s"; return p.sum(); }`,
    },
    [],
  ],
  [
    "a module that changes what all objects inherit",
    {
      "point.mjs": `class P { constructor(x) { this.x = x; } } export function make(x) { var p = new P(x); return p.extra + p.x; }`,
      "patch.mjs": `Object.defineProperty(Object.prototype, "extra", { get: function () { return "e"; }, configurable: true }); export function undo() { delete Object.prototype.extra; }`,
      "main.mjs": `import { undo } from "./patch.mjs"; import { make } from "./point.mjs"; export function test() { var r = make(1); undo(); return [r, make(2)].join(); }`,
    },
    [],
  ],
  [
    "none where modules import each other, since one runs before what it imports",
    {
      "a.mjs": `import { B } from "./b.mjs"; export class A { constructor() { this.v = 1; } } export function b() { return new B().w; }`,
      "b.mjs": `import { A } from "./a.mjs"; export class B { constructor() { this.w = new A().v; } }`,
      "main.mjs": `import { b } from "./a.mjs"; export function test() { return b(); }`,
    },
    [],
  ],
];

describe("#9165 sealed classes of several modules", { timeout: 120_000 }, () => {
  it.each(rows)("%s", (_, modules, sealed) => checkModules(modules, sealed));
});
