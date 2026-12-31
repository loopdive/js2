// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7267 — `JSON.parse` in every place a program may call it, and names of the
// program's own that hide `JSON` and other global names.
import { expect, it } from "vitest";
import { bothAnswers, printedLines } from "./helpers/both-answers.js";

/** A module's `test()` answers as in Node, and a script, which throws what it finds wrong, completes. */
async function agrees(source: string): Promise<void> {
  if (!/\bexport\b/.test(source)) {
    new Function(source)();
    return expect(await printedLines(`${source}\nconsole.log("completed");`)).toEqual(["completed"]);
  }
  const { js2, node } = await bothAnswers(source, "test", [], { skipSemanticDiagnostics: true });
  expect(js2).toBe(node);
}

const CASES: Record<string, string> = {
  "object, array, string, number and literal texts in a script": `var to = '{"a":1,"b":"x","c":[true,null]}', ta = "[1,2,3]", ts = '"str"', tn = " 5e1 ", tt = "true", tz = "null";
var o = JSON.parse(to);
if (o.a !== 1 || o.b !== "x") throw "object";
var p = JSON.parse(ta);
if (p.length !== 3) throw "array";
var q = JSON.parse(ts);
if (q !== "str") throw "string";
var n = JSON.parse(tn);
if (n !== 50) throw "number";
var vt = JSON.parse(tt);
if (vt !== true) throw "true";
var vz = JSON.parse(tz);
if (vz !== null) throw "null";`,
  "literal number texts": `var a = JSON.parse("4.35"); var b = JSON.parse("5e-324");
var c = JSON.parse("1.7976931348623157e308"); var d = JSON.parse("12345678901234567890");
if (a !== 4.35 || b !== 5e-324 || c !== 1.7976931348623157e308 || d !== 12345678901234567890) throw "fold";`,
  "the text of a constant": `const t = "4.35";
function f(): boolean { return JSON.parse(t) === 4.35; }
export function test(): number { return f() ? 1 : 0; }`,
  "a string-typed text read from a var": `var text = '{"k":"v"}';
var o = JSON.parse(text);
if (o.k !== "v") throw "k";`,
  "an invalid text throws": `var name;
try { JSON.parse("{"); } catch (e) { name = e.name; }
if (name !== "SyntaxError") throw name;`,
  "a statement-position call": `var t = "[1]";
JSON.parse(t);
if (t !== "[1]") throw "t";`,
  "a typed function parameter": `function f(s: string): any { return JSON.parse(s); }
export function test(): number { return f('{"n":7}').n === 7 ? 1 : 0; }`,
  "a top-level function of a module": `function top(s: string): boolean { return JSON.parse(s).k === 3; }
export function test(): number { return top('{"k":3}') ? 1 : 0; }`,
  "a method in a module": `class C { m(s: string): boolean { return JSON.parse(s).k === 2; } }
export function test(): number { return new C().m('{"k":2}') ? 1 : 0; }`,
  "a closure in a module": `function outer(s: string): boolean { const g = (): boolean => JSON.parse(s).k === 4; return g(); }
export function test(): number { return outer('{"k":4}') ? 1 : 0; }`,
  "a method in a script": `class C { m(s) { return JSON.parse(s).k === 2; } }
if (!new C().m('{"k":2}')) throw "m";`,
  "a closure in a script": `function outer(s) { const g = () => typeof JSON.parse(s).k === "number"; return g(); }
if (!outer('{"k":4}')) throw "outer";`,
  "a module's own statement": `const o = JSON.parse('{"a":3}');
export function test() { return o.a === 3 ? 1 : 0; }`,
  "a reviver": `var o = JSON.parse('{"a":1}', function (k, v) { return v; });
if (o.a !== 1) throw 0;`,
  "a number instead of a text": `var o = JSON.parse(12);
if (o !== 12) throw 0;`,
  "a script var JSON": `var JSON = { parse: function (s) { return 7; } };
if (JSON.parse("1") !== 7) throw 0;`,
  "a script function JSON": `function JSON() {}
JSON.parse = function (s) { return 7; };
if (JSON.parse("1") !== 7) throw 0;`,
  "a let JSON declared after use in a function": `function f() { return JSON.parse("1"); }
let JSON = { parse: function (s) { return 7; } };
if (f() !== 7) throw 0;`,
  "a JSON parameter": `function f(JSON) { return JSON.parse("1"); }
if (f({ parse: function (s) { return 7; } }) !== 7) throw 0;`,
  "an inner-scope JSON": `function f() { var JSON = { parse: function (s) { return 7; } }; return JSON.parse("1"); }
if (f() !== 7) throw 0;`,
  "a script function parseInt": `function parseInt(s) { return 7; }
if (parseInt("5") !== 7) throw "parseInt";`,
  "a script function parseInt as a value": `function parseInt(s) { return 7; }
var f = parseInt;
function inside() { return parseInt("5"); }
if (typeof parseInt !== "function" || f("5") !== 7 || inside() !== 7 || ["5"].map(parseInt)[0] !== 7) throw "value";`,
  "an inner-scope escape": `function f() { var escape = function (s) { return "e"; }; return escape("<"); }
if (f() !== "e") throw "escape";`,
};

it.each(Object.entries(CASES))("#7267 %s", (_, source) => agrees(source));
