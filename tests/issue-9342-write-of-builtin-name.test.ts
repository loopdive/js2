// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9342) A program that writes the bare name of a built-in replaces a property of the global object.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";
describe("#9342 — a write of a built-in's bare name", () => {
  it.concurrent.each([
    `if (typeof BigInt === "undefined") BigInt = (n) => n; console.log(String(BigInt(3) + 4n));`,
    `const M = Map; Map = class { get() { return 7; } }; console.log(String(new Map().get()), String(new M([[1, 2]]).get(1)), String(globalThis.Map === Map));`,
    `function f() { Set = undefined; } console.log(typeof Set); f(); console.log(typeof Set); try { new Set(); } catch (e) { console.log(e.name); }`,
    `[Array, { a: Date }] = [1, { a: 2 }]; console.log(String(Array), String(Date), String([3].map((x) => x + 1)));`,
    `try { undeclared = 1; } catch (e) { console.log(e.name); } console.log(typeof undeclared);`,
    `function g(Map) { Map = 3; return Map; } console.log(String(g(1)), String(new Map([[1, 2]]).size));`,
    `for (Map of [1, 2]); console.log(String(Map));`,
    `Number += "x"; console.log(typeof Number); Map ||= 1; Map &&= 2; console.log(String(Map));`,
    `Date++; console.log(String(Date));`,
    `const run = (t) => eval(t); try { nowhere = 1; } catch (e) { console.log(e.name); } try { nowhere += 1; } catch (e) { console.log(e.name); }`,
    `Object = null; console.log(JSON.stringify({ a: [1] }), String({}.hasOwnProperty("a")));`,
  ])(
    "in a module: %s",
    async (t) => {
      await modulesPrintAsNode({ "entry.mjs": t });
    },
    240_000,
  );
  it.concurrent.each([
    `String = function () { return "x"; }; var out = String("a");`,
    `globalThis.String = function () { return "x"; }; var out = String("a");`,
    `function f(String) { return String; } function g() { String = f; } var out = String(f("a"));`,
    `Map = 5; var out = String(Map) + (this.Map === 5) + delete this.Map + typeof Map;`,
    `function f() { "use strict"; Object = 3; return Object; } var o = Object; var out = f() + o.keys({ a: 1 })[0];`,
    `var out = typeof Set; Set = Set; out += typeof Set + delete Set; out += typeof Set;`,
  ])(
    "in a script: %s",
    async (t) => {
      await agreesWithNode(t, true, runnerOptions(), freshRealmOut);
    },
    240_000,
  );
});
