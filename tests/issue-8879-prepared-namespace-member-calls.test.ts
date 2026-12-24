// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8879 — `ns.f()` of a namespace import whose export is no plain function declaration, or whose function reads `this`:
// a member call on the module namespace object, on the Prepared whole-program path.
import { describe, expect, it } from "vitest";
import { modulesAgreeWithNode, modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const NAME = `function name(f) { try { f(); return "none"; } catch (e) { return e.name; } }`;

describe("#8879 calls of a namespace import's member", { timeout: 240_000 }, () => {
  it("calls what a const, a let or a var export holds, as the first value of the program", async () => {
    await modulesAgreeWithNode({
      "lib.mjs": `export const inc = (x) => x + 1; var twice = function (x) { return x * 2; }; export { twice, twice as two };
        export let swap = (x) => x; export function change() { swap = (x) => x * 100; }
        export const has = Object.prototype.hasOwnProperty; export const count = function () { return arguments.length; };`,
      "entry.mjs": `import * as ns from "./lib.mjs"; var out = "" + ns.inc(1) + ns.twice(ns.inc(ns.two(2)));
        out += ns.swap(3); ns.change(); out += ns.swap(3) + "" + ns.has("inc") + ns.has("nope") + ns.count(1, 2, 3);
        for (var i = 0; i < 3; i++) out += [i].map((x) => ns.inc(x)).join() + ns.inc(...[i]);`,
    });
  });

  it("binds the namespace object as `this`, and undefined where the call has no reference to it", async () => {
    await modulesAgreeWithNode({
      "lib.mjs": `export let k = 7; export function grow() { k++; } export const same = function (o) { return this === o; };
        export function read() { return this === undefined ? "none" : this.k; } export const arrow = () => typeof this;`,
      "entry.mjs": `import * as ns from "./lib.mjs"; import { read } from "./lib.mjs"; var bare = ns.read;
        var out = "" + ns.same(ns) + ns.same(undefined) + ns.read() + read() + bare() + (0, ns.read)() + ns.arrow();
        ns.grow(); out += ns.read() + ns.read.call({ k: 1 });`,
    });
  });

  it("follows a rewritten function declaration, a function that replaces itself, and a re-export", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": `export function f(x) { return x + 1; } export function change() { f = (x) => x * 100; }
        export var assign = function () {
          assign = Object.assign || function (t) { return t; }; return assign.apply(this, arguments); };`,
      "lib.mjs": `export { f as g } from "./leaf.mjs"; export * from "./leaf.mjs"; export const own = () => "own";`,
      "entry.mjs": `import * as ns from "./lib.mjs"; var out = "" + ns.g(2); ns.change(); out += ns.g(2) + ns.f(3);
        out += JSON.stringify(ns.assign({ a: 1 }, { b: 2 })) + ns.assign({}, { c: 3 }).c + ns.own();`,
    });
  });

  it("calls through an optional chain", async () => {
    await modulesAgreeWithNode({
      "lib.mjs": `export const f = (x) => x + 1; export function g(x) { return x * 3; } export let none;`,
      "entry.mjs": `import * as ns from "./lib.mjs"; var n = 0;
        var out = "" + ns.f?.(1) + ns?.g(2) + ns.g?.(3) + ns.none?.(n++) + n;`,
    });
  });

  it("throws where the export holds no function or is not initialized, with the arguments evaluated or not", async () => {
    await modulesAgreeWithNode({
      "lib.mjs": `export const three = 3; export let none; export const fail = () => { throw new RangeError("r"); };`,
      "entry.mjs": `import * as ns from "./lib.mjs"; import * as self from "./entry.mjs"; ${NAME} var n = 0;
        var out = name(() => ns.three(n++)) + name(() => ns.none(n++)) + name(() => ns.gone(n++)) + n;
        out += name(() => self.late(n++)) + n; export const late = () => 5; out += self.late();
        try { try { ns.fail(); } finally { out += "f"; } } catch (e) { out += e.name; }`,
    });
  });

  it("leaves a name that shadows the namespace alone", async () => {
    await modulesAgreeWithNode({
      "lib.mjs": `export const f = (x) => x + 1;`,
      "entry.mjs": `import * as ns from "./lib.mjs"; var out = "" + (function (ns) { return ns.f(2); })({ f: (x) => x * 7 });
        out += ns.f(2);`,
    });
  });

  it("passes the namespace object of a module that runs no top-level code (#8836)", async () => {
    await modulesPrintAsNode({
      "lib.mjs": `export function f() { return this; }`,
      "entry.mjs": `import * as ns from "./lib.mjs"; console.log(ns.f(1) === ns, Object.keys(ns.f()).join());`,
    });
  });

  it("makes the namespace object of a module whose default is an expression (#8974)", async () => {
    await modulesPrintAsNode({
      "lib.mjs": `export const f = (x) => x; export default (x) => x;`,
      "entry.mjs": `import * as ns from "./lib.mjs"; console.log(ns.f(1), ns.default(2));`,
    });
  });
});
