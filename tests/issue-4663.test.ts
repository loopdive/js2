// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4663 — an array becomes a string or a number by `Array.prototype.toString`, also when the program has replaced it,
// or `join`, which it calls. A replaced `Object.prototype.toString` does not matter to an array.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

/** Every way to make a primitive of an array, printed. */
const USES = `
function show(name, use) { try { print(name + ": " + typeof use() + " " + use()); } catch (e) { print(name + " threw " + e.name); } }
var a = [1, 2];
var one = [7];
show("empty + string", function () { return "" + a; });
show("string + empty", function () { return a + ""; });
show("empty array", function () { return "" + []; });
show("holes", function () { return "" + [1, , 3]; });
show("equality", function () { return a == "OV"; });
show("plus", function () { return +one; });
show("minus", function () { return one - 1; });
show("number plus array", function () { return 1 + one; });
show("template", function () { return \`\${a}\`; });
show("String()", function () { return String(a); });
show("toString()", function () { return a.toString(); });
`;

const override = (body: string) => `Array.prototype.toString = function () { ${body} };`;

const PROGRAMS: Record<string, string> = {
  "no replacement": "",
  "a string": override('return "OV";'),
  "a number": override("return 7;"),
  "a value of the receiver": override('return "L" + this.length;'),
  "an object, so valueOf and then a TypeError": override("return {};"),
  null: override("return null;"),
  undefined: override("return undefined;"),
  "a value that is no function": "Array.prototype.toString = 5;",
  "through defineProperty": `Object.defineProperty(Array.prototype, "toString", {
    value: function () { return "OV"; }, writable: true, configurable: true });`,
  "in a branch that does not run": `var n = 0; for (var i = 0; i < 1; i++) n++; if (n > 5) { ${override('return "OV";')} }`,
  "in a branch that runs": `var n = 0; for (var i = 0; i < 1; i++) n++; if (n > 0) { ${override('return "OV";')} }`,
  "of join": 'Array.prototype.join = function () { return "J"; };',
  "of Object.prototype.toString": 'Object.prototype.toString = function () { return "OBJ"; };',
  "of Object.prototype.toString, with Array.prototype read as a value":
    'Object.prototype.toString = function () { return "OBJ"; }; var p = Array.prototype; var q = Object.getPrototypeOf([]);',
  "of the toString of strings and functions": `String.prototype.toString = function () { return "S"; };
    Function.prototype.toString = function () { return "F"; };`,
};

describe("#4663 — an array as a primitive, after a replacement of Array.prototype.toString by a function that returns", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_, program) => {
    await printsAsNode(`${program}\n${USES}`);
  });
});
