// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8632) The two built-in calls from-ast intercepts, one-argument JSON.stringify and Object.prototype.toString.call, on
// the Prepared path: of an operand the checker can type, and of a value without a JSON text. Each against node.
import { afterEach, describe, it } from "vitest";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const PRELUDE = `
var log = [];
function note(name, make) { try { log.push(name + ":" + make()); } catch (e) { log.push(name + "!" + e.name); } }
`;
const agrees = (body: string) => agreesWithNode(`${PRELUDE}${body}\nvar out = log.join("\\n");`, true, runnerOptions());

describe("#8632 the operand and the answer of an intercepted call", { timeout: 300_000 }, () => {
  it("serializes an operand of any static type", () =>
    agrees(`
note("num", function () { return JSON.stringify(123); });
note("str", function () { return JSON.stringify("a\\u2028b"); });
note("strv", function () { var s = "x" + 1; return JSON.stringify(s); });
note("nil", function () { return JSON.stringify(null); });
note("bool", function () { return JSON.stringify(true) + JSON.stringify(false); });
note("numobj", function () { return JSON.stringify(new Number(8.5)); });
note("arr", function () { return JSON.stringify([1, "a", null]); });
note("obj", function () { return JSON.stringify({ a: 1 }); });
note("inst", function () { function C() { this.a = 1; } return JSON.stringify(new C()); });
note("strjson", function () { String.prototype.toJSON = function () {}; return String(JSON.stringify("a")); });
`));

  it("answers undefined for a value without a JSON text", () =>
    agrees(`
note("undefvar", function () { var o = {}; return String(JSON.stringify(o.zz)); });
note("fnvar", function () { var o = { f: function () {} }; return String(JSON.stringify(o.f)); });
note("undef", function () { return String(JSON.stringify(undefined)); });
note("fn", function () { return String(JSON.stringify(function () {})); });
note("sym", function () { return String(JSON.stringify(Symbol("d"))); });
note("symv", function () { var s = Symbol("d"); return String(JSON.stringify(s)); });
`));

  it("gives a string its consumers can use", () =>
    agrees(`
note("len", function () { return JSON.stringify({ a: 1 }).length + JSON.stringify([1]).split(",").length; });
note("cmp", function () { var x = { a: 1 }, y = { a: 1 }; return JSON.stringify(x) === JSON.stringify(y); });
note("tern", function () { var v = [1]; return typeof JSON !== "undefined" ? JSON.stringify(v) : '"' + v + '"'; });
note("cat", function () { var v = [1]; return "a" + JSON.stringify(v) + "b"; });
note("sw", function () { var s = JSON.stringify([1]); switch (s) { case "[1]": return "y"; } return "n"; });
note("tmpl", function () { return "x" + JSON.stringify([1]); });
`));

  it("classifies an operand of any static type", () =>
    agrees(`
note("tagn", function () { return Object.prototype.toString.call(1) + Object.prototype.toString.call("a") + Object.prototype.toString.call(true) + Object.prototype.toString.call(function () {}) + Object.prototype.toString.call({ a: 1 }) + Object.prototype.toString.call(null); });
`));
});
