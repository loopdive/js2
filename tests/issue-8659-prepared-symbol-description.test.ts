// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8659) `symbol.description` where the program holds Object.prototype but not Symbol.prototype, against node.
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
};

describe("#8659 symbol.description on the Prepared path", () => {
  for (const [name, source] of Object.entries(PROGRAMS)) {
    it(name, () => agreesWithNode(source, true, runnerOptions(), freshRealmOut), 120_000);
  }
});
