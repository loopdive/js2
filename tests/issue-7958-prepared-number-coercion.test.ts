// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("converts primitive inputs and observes object and callable coercion in order", async () => {
  const script = `
var trace = "";
function number(value) { return value - 0; }
var object = {
  valueOf: function () { trace += "v"; return {}; },
  toString: function () { trace += "s"; return "15"; }
};
function callable() {}
callable.valueOf = function () { trace += "f"; return 4; };

var nan = number(NaN), undef = number(undefined);
var primitive = (nan !== nan) + "|" + (undef !== undef) + "|" + (1 / number(-0)) + "|" +
  number(null) + "|" + number(true) + "|" + number(false) + "|" + number("12") + "|" + number(Infinity);
var converted = number(object) + "|" + number(callable) + "|" + trace;

var holder = {
  get text() { trace += "t"; return "7"; },
  get pos() { trace += "p"; return 0; }
};
var plain = holder.text.charCodeAt(holder.pos);
var end = "7".charCodeAt(1);
Object.defineProperty(String.prototype, "charCodeAt", {
  configurable: true,
  get: function () {
    trace += "m";
    return function () { trace += "c"; return "57"; };
  }
});
var n = holder.text.charCodeAt(holder.pos);
var answer = n >= 48 && n <= 57 ? n - 48 : -1;
var out = primitive + "|" + converted + "|" + trace + "|" + plain + "|" + (end !== end) +
  "|" + answer + "|" + (n === 57);
`;
  await agreesWithNode(script, true, runnerOptions(), freshRealmOut);
}, 300_000);
