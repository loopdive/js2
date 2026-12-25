// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9218 — In a program of two realms every function knows its own, a constructor finds the default prototype there,
// code given to another realm as text runs in it, and each realm's global object holds the names given to it.
import { describe, it } from "vitest";
import { agreesInTwoRealms } from "./helpers/two-realms.js";

const SLOW = 300_000;

const CASES: Readonly<Record<string, string>> = {
  "takes the default prototype from newTarget's realm": `
var C = new other.Function();
C.prototype = null;
var made = [];
made.push(Object.getPrototypeOf(Reflect.construct(Array, [1], C)) === other.Array.prototype);
made.push(Object.getPrototypeOf(Reflect.construct(Error, ["m"], C)) === other.Error.prototype);
made.push(Object.getPrototypeOf(Reflect.construct(Date, [0], C)) === other.Date.prototype);
made.push(Object.getPrototypeOf(Reflect.construct(Map, [], C)) === other.Map.prototype);
made.push(Object.getPrototypeOf(Reflect.construct(Uint8Array, [1], C)) === other.Uint8Array.prototype);
made.push(Object.getPrototypeOf(Reflect.construct(Function, [], C)) === other.Function.prototype);
var bound = C.bind(null);
made.push(Object.getPrototypeOf(Reflect.construct(Array, [], bound)) === other.Array.prototype);
function Own() {}
Own.prototype = 1;
made.push(Object.getPrototypeOf(Reflect.construct(other.Array, [], Own)) === Array.prototype);
C.prototype = made;
made.push(Object.getPrototypeOf(Reflect.construct(Array, [], C)) === made);
out = made.join();`,
  "runs code given as text in the realm of the built-in it is given to": `
var getThis = other.Function("return this;");
var out = [getThis() === other, getThis instanceof other.Function, getThis instanceof Function, String(getThis)].join();
out += ";" + [other.eval("this") === other, other.eval("[]") instanceof other.Array, other.eval("var x = 2; x + 1"), other.x, typeof x].join();
var Class = other.eval("(class { #p = 1; read(o) { return o.#p; } })");
out += ";" + [new Class().read(new Class()), Object.getPrototypeOf(Class) === other.Function.prototype].join();
var generator = Object.getPrototypeOf(other.eval("(0, function* () {})")).constructor;
out += ";" + [generator("yield 1;")().next().value, generator !== Object.getPrototypeOf(function* () {}).constructor].join();`,
  "looks a function's inherited names up in the function's realm": `
var f = other.eval("(function () {})");
class D extends f {}
out = [f.constructor === other.Function, f.call === other.Function.prototype.call, D.constructor === other.Function].join();
var generator = other.eval("(function* () { calls += 1; return this; })");
other.calls = 1;
out += ";" + [generator.constructor === Object.getPrototypeOf(function* () {}).constructor, generator().next().value === other];
out += ";" + other.calls;`,
  "keeps the names each global object is given apart": `
other.calls = 1;
new other.Function("calls += 1;")();
out = ["calls" in globalThis, other.calls, typeof other.absent].join();
other.shared = null;
out += ";" + [other.shared, "shared" in globalThis, Object.keys(other).includes("shared")].join();
Object.defineProperty(other, "fixed", { value: 1 });
out += ";" + [other.fixed, typeof Object.getOwnPropertyDescriptor(other, "out")].join();
var names = Object.getOwnPropertyNames(other);
out += ";" + ["Map", "NaN", "calls", "fixed", "out"].map(function (name) { return names.includes(name); }).join();`,
};

describe("#9218 the realm of functions and of code given as text", () => {
  for (const [title, body] of Object.entries(CASES)) it(title, () => agreesInTwoRealms(body), SLOW);
});
