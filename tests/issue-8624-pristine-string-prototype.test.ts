// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8624: the two facts about a whole program that a direct call of a string method and the type of its answer need. */
import { describe, expect, it } from "vitest";
import { memberIsRealms, prototypesArePristine } from "../src/ir/realm/pristine-prototypes.js";
import { ts } from "../src/ts-api.js";

const file = (source: string) => ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true);
/** Stands for the checker: the variable `i` is a number. */
const isNumber = (key: ts.Expression) => ts.isIdentifier(key) && key.text === "i";
const isPristine = (source: string) => prototypesArePristine("String", [file(source)], isNumber);

const CALLS = `var a = ["ab"], i = 0; a[i].charCodeAt(0);`;

describe("#8624 String.prototype is the realm's", () => {
  it.each([
    ["calls only", CALLS],
    ["a method borrowed from it", `${CALLS} String.prototype.trim.call(" a ");`],
    ["a method borrowed from Object.prototype", `${CALLS} Object.prototype.toString.call(a);`],
    ["a change of Array.prototype", `${CALLS} Array.prototype.indexOf = f;`],
    ["statics of the realm", "String.fromCharCode(1); String['raw'](x); Object.keys(a); Array.patch();"],
    [
      "a comparison with the constructor",
      "x === String; typeof String; x instanceof String; String(x); new String(x);",
    ],
    ["a method of that name on an object", `${CALLS} ({ charCodeAt: f }); a[i] = f;`],
  ])("in a program with %s", (_, source) => {
    expect(isPristine(source)).toBe(true);
  });

  it.each([
    ["a stored method", "String.prototype.charCodeAt = f;"],
    ["a compound store", "String.prototype.charCodeAt ||= f;"],
    ["a store to a computed key", "String.prototype[k] = f;"],
    ["a computed read of the constructor", "String[k].charCodeAt = f;"],
    ["a computed read of any value", "x[k].charCodeAt = f;"],
    ["a string key", `String["prototype"].charCodeAt = f;`],
    ["an alias of the constructor", "var S = String; S.prototype.charCodeAt = f;"],
    ["an alias of the prototype", "var p = String.prototype; p.charCodeAt = f;"],
    ["a destructured prototype", "var { prototype: p } = String; p.charCodeAt = f;"],
    ["defineProperty", `Object.defineProperty(String.prototype, "charCodeAt", { value: f });`],
    ["defineProperties", "Object.defineProperties(String.prototype, { charCodeAt: { value: f } });"],
    ["Object.assign", "Object.assign(String.prototype, { charCodeAt: f });"],
    ["Reflect.set", `Reflect.set(String.prototype, "charCodeAt", f);`],
    ["Reflect.defineProperty", `Reflect.defineProperty(String.prototype, "charCodeAt", { value: f });`],
    ["setPrototypeOf", "Object.setPrototypeOf(String.prototype, { charCodeAt: f });"],
    ["getPrototypeOf", `Object.getPrototypeOf("").charCodeAt = f;`],
    ["__proto__", `"".__proto__.charCodeAt = f;`],
    ["constructor", `"".constructor.prototype.charCodeAt = f;`],
    ["__defineGetter__", `String.prototype.__defineGetter__("charCodeAt", f);`],
    ["delete", "delete String.prototype.charCodeAt;"],
    ["delete in parentheses", "delete (String.prototype.charCodeAt);"],
    ["__defineGetter__ in parentheses", `(String.prototype.__defineGetter__)("charCodeAt", f);`],
    ["a method in parentheses that answers its receiver", "(String.prototype.valueOf)().charCodeAt = f;"],
    ["a store in parentheses", "(String.prototype.charCodeAt) = f;"],
    [
      "a getter that sees the prototype as this",
      `Object.defineProperty(Object.prototype, "me", { get() { this.charCodeAt = f; } }); String.prototype.me;`,
    ],
    ["a method of the constructor", "String.patch = function () { this.prototype.charCodeAt = f; }; String.patch();"],
    ["a string key of the constructor", `String["patch"]();`],
    ["an optional call on the constructor", "String?.patch();"],
    [
      "a method of every function",
      "Function.prototype.patch = function () { this.prototype.trim = f; }; String.patch();",
    ],
    ["a getter of every function", "String.p;"],
    ["a method of the realm that answers its receiver", "String.valueOf().prototype.charCodeAt = f;"],
    ["a method of Object", "Object.patch = function () { this.prototype.charCodeAt = f; }; Object.patch();"],
    [
      "a static of the realm that is replaced",
      "String.raw = function () { this.prototype.charCodeAt = f; }; String.raw();",
    ],
    ["a conversion of the constructor", `Function.prototype.toString = f; String == "";`],
    ["a numeric key of the constructor", "String[0]();"],
    ["the constructor asked whether it is an instance", "String instanceof K;"],
    ["the constructor in a loose comparison", `String == "";`],
    ["the constructor as a callback", "Array.prototype.map.call(a, String);"],
    ["the constructor as a tag", "String`x`;"],
    ["a change of Function.prototype", "Function.prototype.toString = f;"],
    ["a computed read of the constructor's name", `x["Str" + "ing"].prototype.charCodeAt = f;`],
    ["the global object", "globalThis.String.prototype.charCodeAt = f;"],
    ["eval", `eval("String.prototype.charCodeAt = f");`],
    ["an indirect eval", `(0, eval)("String.prototype.charCodeAt = f");`],
    ["new Function", `new Function("String.prototype.charCodeAt = f")();`],
    ["with", "with (String) prototype.charCodeAt = f;"],
  ])("not in one with %s", (_, change) => {
    expect(isPristine(`${CALLS} ${change}`)).toBe(false);
  });

  it("may be changed by an array method that another file replaces", () => {
    const main = file(`${CALLS} p(); Array.prototype.map.call([1], String);`);
    const other = file("export function p() { Array.prototype.map = f; }");
    expect(prototypesArePristine("String", [main, other], isNumber)).toBe(false);
  });
});

it.each([
  ["delete Array.prototype.push;", false],
  ["delete (Array.prototype.push);", false],
  ["(Array.prototype.push);", true],
  ["Array.isArray(x);", true],
  ["Array.patch();", false],
  ["Array[0]();", false],
  ["Array instanceof K;", false],
  ["x.isArray = f; Array.isArray(x);", false],
])("#8624 Array.prototype is the realm's after %s", (source, wanted) => {
  expect(prototypesArePristine("Array", [file("[].push(1);"), file(source)], isNumber)).toBe(wanted);
});

describe("#8624 every member of a name is the realm's", () => {
  const isRealms = (source: string) => memberIsRealms("charCodeAt", [file(CALLS), file(source)], isNumber);

  it.each([
    ["a read", "x.charCodeAt;"],
    ["a store of an element", "a[i] = f;"],
    ["another name", "x.indexOf = f; ({ indexOf: f });"],
    ["an own key of data", "Object.keys(x);"],
  ])("with %s", (_, source) => {
    expect(isRealms(source)).toBe(true);
  });

  it.each([
    ["a store", "x.charCodeAt = f;"],
    ["a literal's method", "({ charCodeAt() {} });"],
    ["a literal's getter", "({ get charCodeAt() { return f; } });"],
    ["a shorthand", "({ charCodeAt });"],
    ["a class's method", "class C { charCodeAt() {} }"],
    ["a class's field", "class C { charCodeAt = f; }"],
    ["a string", `x["charCodeAt"] = f;`],
    ["a name in a list", `for (var k of ["charCodeAt"]) g(k);`],
    ["a store to an unknown key", "x[k] = f;"],
    ["a computed key of a literal", "({ [k]: f });"],
    ["a computed method of a class", "class C { [k]() {} }"],
    ["defineProperty with an unknown key", "Object.defineProperty(x, k, { value: f });"],
    ["__defineGetter__ with an unknown key", "x.__defineGetter__(k, f);"],
    ["Reflect.set with an unknown key", "Reflect.set(x, k, f);"],
    ["a spread that may hand in the key", "Object.defineProperty(...x);"],
    ["a spread behind the object", "Reflect.set(x, ...y);"],
    ["a proxy", "new Proxy(x, y);"],
    ["Object.fromEntries", "Object.fromEntries(x);"],
    ["eval", "eval(s);"],
  ])("not with %s", (_, source) => {
    expect(isRealms(source)).toBe(false);
  });
});
