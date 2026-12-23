// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8699 — ArraySpeciesCreate (§23.1.3's 10.4.2.2) with the `@@species` a program gives %Array% itself: `undefined` and
// `null` make a plain array, a constructor makes the result, anything else throws. Checked against node.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const species = (value: string) =>
  `Object.defineProperty(Array, Symbol.species, { get: function () { return ${value}; }, configurable: true });`;

it.each([
  [
    "undefined, null, %Array% and a data property make a plain array",
    `var out = "";
function made(a) { out += a.length + ":" + Array.isArray(a) + ":" + a.join() + "|"; }
${species("undefined")} made([1, 2, 3].slice(1)); made([1].concat([2]));
${species("null")} made([1, 2, 3].map(function (x) { return x * 2; }));
${species("Array")} made([1, 2, 3].filter(function (x) { return x > 1; }));
Object.defineProperty(Array, Symbol.species, { value: undefined, configurable: true }); made([4, 5].slice(0, 1));`,
  ],
  [
    "a constructor makes the result, with the length the method passes",
    `function Made(length) { this.asked = length; }
${species("Made")}
var sliced = [1, 2, 3].slice(1), mapped = [1, 2].map(function (x) { return x + 1; });
var out = (sliced instanceof Made) + ":" + sliced.asked + ":" + sliced.length + ":" + sliced[0] + sliced[1]
  + "|" + (mapped instanceof Made) + ":" + mapped.asked + ":" + mapped[1] + "|" + Array.isArray(sliced);`,
  ],
  [
    "a value that is no constructor and a getter that throws",
    `function threw(use) { try { use(); return "none"; } catch (e) { return e.constructor.name; } }
${species("1")} var out = threw(function () { [1].slice(0); });
${species("{}")} out += threw(function () { [1].concat(2); });
Object.defineProperty(Array, Symbol.species, { get: function () { throw new EvalError("s"); }, configurable: true });
out += threw(function () { [1].slice(0); });`,
  ],
])("a species of %%Array%%: %s", (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), 300_000);
