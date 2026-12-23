// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8659) `symbol.description` where the program holds Object.prototype but not Symbol.prototype, and prototypes of
// Symbol and BigInt changed without their name, against node.
import { afterAll, describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterAll(yieldToRpc);

const PROGRAMS: Readonly<Record<string, string>> = {
  "after a computed read and an Object static": `
    var o = {}, s = Symbol("q"), none = Symbol(); o[s] = 1;
    Object.keys({}); var out = o[s] + "|" + s.description + "|" + none.description;`,
  "of a value that may be a Symbol, an object or a primitive": `
    function describe(value) { return value.description; }
    var o = { description: "own" }, s = Symbol("q"); o[s] = 1; Object.keys({});
    Object.prototype.description = "root";
    var out = [o[s], describe(s), describe(o), describe({}), describe(1), describe("x"), describe(function () {})].join();`,
  "of a Symbol.prototype reached by destructuring": `
    function describe(value) { return value.description; }
    var { prototype } = Symbol; delete prototype.description; Object.prototype.description = "root";
    var out = [describe(Symbol("a")), describe({}), describe(1)].join();`,
  "of a Symbol.prototype reached through a function": `
    function prototypeOf(constructor) { return constructor.prototype; }
    Object.defineProperty(prototypeOf(Symbol), "description", { get: function () { return "patched"; } });
    var out = Symbol("a").description;`,
  "of a BigInt.prototype reached by a computed key": `
    var key = "proto", prototype = BigInt[key + "type"]; prototype.foo = "own"; Object.prototype.foo = "root";
    var out = BigInt(1).foo;`,
  "with Symbol as a value and its prototype unchanged": `
    var S = Symbol, s = S("a"); var out = [s.description, s.toString(), Symbol("b").description].join();`,
};

describe("#8659 symbol.description on the Prepared path", () => {
  for (const [name, source] of Object.entries(PROGRAMS)) {
    it(name, () => agreesWithNode(source, true, runnerOptions(), freshRealmOut), 120_000);
  }
});
