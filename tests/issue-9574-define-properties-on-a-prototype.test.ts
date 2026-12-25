// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9574) Object.defineProperties on Object.prototype and Function.prototype, against node.
import { afterEach, describe, it } from "vitest";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

describe("#9574 Object.defineProperties on a prototype the realm holds in part", { timeout: 300_000 }, () => {
  it("defines keys the prototype holds and new ones", () =>
    agreesWithNode(
      `
var out = "";
var added = { zork: { value: 1, configurable: true }, toString: { value: function () { return "mine"; }, writable: true } };
out += (Object.defineProperties(Object.prototype, added) === Object.prototype) + " " + {}.zork + " " + String({});
Object.defineProperties(Function.prototype, { own: { get: function () { return "getter"; } } });
out += " " + (function () {}).own + " " + Object.keys({}).length;
try { Object.defineProperties(Object.prototype, { zork: 1 }); } catch (e) { out += " " + e.name; }
out += " " + Object.defineProperties({}, { a: { value: 2, enumerable: true } }).a;
`,
      true,
      runnerOptions(),
    ));
});
