// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9773 — A text that the program puts together at run time runs in the realm of the `eval` or `Function` it is given
// to, or throws that realm's SyntaxError; a `var` of it may have the name of a `let` of the first realm's Script; and a
// loop over a list makes a realm in each round.
import { describe, expect, it } from "vitest";
import { agreesInTwoRealms, OTHER, stopOf } from "./helpers/two-realms.js";

const SLOW = 300_000;

const CASES: Readonly<Record<string, string>> = {
  "a text with the name of each constructor of a list": `
for (var C of [Int8Array, Float64Array, Uint8ClampedArray]) {
  var made = other.eval("new " + C.name + "([1.5])");
  out += [made[0], made instanceof other[C.name], made instanceof C].join() + ";";
}`,
  "a text with a list as JSON": `
for (var list of [[1, 2], ["a", null], []]) out += other.eval("(" + JSON.stringify(list) + ").length") + ";";`,
  "a text a function of the program puts together": `
function sum(a, b) { return other.eval(a + " + " + b); }
out = [sum(1, 2), sum("'x'", 3)].join();`,
  "a body and a parameter for another realm's Function": `
for (var name of ["p", "q"]) out += new other.Function(name, "return " + name + " * 2;")(21) + ";";`,
  "the global object's name where a function has one of its own": `
globalThis.word = "1";
function run(word) { return other.eval("typeof " + globalThis.word); }
out = [run("missing"), run("2")].join();`,
  "a var with the name of a let of the Script": `
other.eval("var mod = { get() { return 7; } };");
out = [other.eval("mod.get()"), typeof other.mod, typeof globalThis.mod].join();`,
  "a text that is no program, whose SyntaxError is the realm's": `
function thrown(run) {
  try { run(); } catch (error) { return [error instanceof other.SyntaxError, error instanceof SyntaxError].join(); }
  return "none";
}
for (var text of ["'use strict'; var yield = 3;", "return (", "a b"]) {
  out += thrown(function () { other.Function(text); }) + ";" + thrown(function () { other.eval(text); }) + ";";
}`,
  "the realm's own SyntaxError where a text replaces the global": `
other.eval("SyntaxError = function F() { this.name = 'mine'; }");
try { other.eval("a b"); } catch (error) { out = error.name; }`,
  "a realm for each round of a loop over a list": `
var list = [1, 2, 3], globals = [];
for (var at of list) globals.push($262.createRealm().global);
out = [globals[0] === globals[1], globals[2].Array === globals[1].Array, globals[2].eval("[]") instanceof globals[2].Array].join();`,
};

/** Not written by the compiler: the program stops there, where another answer would be wrong. */
const STOPS: Readonly<Record<string, string>> = {
  "a text no trial run knows": `other.eval("1 + " + Date.now());`,
  "that var in the program's own realm": `
var mine = globalThis;
for (var realm of [other, mine]) realm.eval("var mod = 1;");`,
  "it where Function answers for its instances": `
Object.defineProperty(Function, Symbol.hasInstance, { value: () => false });
var mine = globalThis;
for (var realm of [other, mine]) realm.eval("var mod = 1;");`,
};

const STOP = expect.stringMatching(/^__js_value_unsupported/);
/** The Script's `let`, which node's side holds in its function. */
const LET = "let mod = 5;\n";

describe("#9773 texts put together at run time for another realm", () => {
  for (const [title, body] of Object.entries(CASES)) it(title, () => agreesInTwoRealms(LET + body), SLOW);

  for (const [title, body] of Object.entries(STOPS))
    it(`stops at ${title}`, async () => expect(await stopOf(OTHER + LET + body)).toContainEqual(STOP), SLOW);
});
