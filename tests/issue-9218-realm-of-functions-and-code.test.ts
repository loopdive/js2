// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9218 — In a program of two realms every function knows its own, a constructor finds the default prototype there,
// code given to another realm as text runs in it, and each realm's global object holds the names given to it.
import { describe, expect, it } from "vitest";
import { agreesInTwoRealms, OTHER, stopOf } from "./helpers/two-realms.js";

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
  "declares the functions of an eval's text in the realm of that eval (#9733)": `
var out = [other.eval("function f(a) { return a + 1; } var n = 2; f(n)"), other.f(4), typeof f].join();
out += ";" + [other.f instanceof other.Function, other.f instanceof Function, String(other.f)].join();`,
  "keeps the texts of its functions beside a labelled function (#9759)": `
l: function outer() { m: function inner() {} return inner; }
other.eval("function f(a) { return a + 1; }");
out = [String(other.f), String(outer)].join();`,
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
  "throws the errors of a finished construction, a revoked proxy and an arguments object's callee in their realm": `
function thrown(run) {
  try { run(); } catch (error) { return [error instanceof TypeError, error instanceof other.TypeError, error.name].join("/"); }
  return "none";
}
var Null = other.eval("(class extends Object { constructor() { return null; } })");
var Unbound = other.eval("(class extends Object { constructor() {} })");
var Fine = other.eval("(class extends Object { constructor() { super(); this.a = 1; } })");
class Below extends Null { constructor() { super(); } }
out = [new Fine().a, thrown(() => new Null()), thrown(() => new Unbound()), thrown(() => Reflect.construct(Null, [])), thrown(() => new Below())].join();
other.Null = Null;
out += ";" + thrown(() => other.eval("new Null()"));
var revocable = other.Proxy.revocable(function () {}, {});
revocable.revoke();
out += ";" + thrown(() => revocable.proxy());
var own = (function () { "use strict"; return Object.getOwnPropertyDescriptor(arguments, "callee").get; })();
var foreign = new other.Function('"use strict"; return Object.getOwnPropertyDescriptor(arguments, "callee").get;')();
out += ";" + [own === foreign, thrown(own), thrown(foreign)].join();`,
  "takes the default prototype of a RegExp, and through a proxy, from newTarget's realm": `
var C = new other.Function();
C.prototype = null;
var made = Reflect.construct(RegExp, ["a+", "g"], C);
out = [Object.getPrototypeOf(made) === other.RegExp.prototype, String(made.source)].join();
var proxied = new other.Proxy(new Proxy(C, {}), {});
out += ";" + [Object.getPrototypeOf(Reflect.construct(Array, [], proxied)) === other.Array.prototype];
var steps = [];
var pattern = { get source() { steps.push("source"); return "b"; }, get flags() { steps.push("flags"); return { toString() { steps.push("text"); return "i"; } }; }, [Symbol.match]: true };
var target = Object.defineProperty(function () {}.bind(), "prototype", { get() { steps.push("prototype"); return RegExp.prototype; } });
out += ";" + Reflect.construct(RegExp, [pattern], target).flags + steps.join();`,
  "reads the global object's names in a text, hoists its vars and tells a passed undefined from no argument": `
var shown = 1, absent;
other.shown = 7;
out = [other.eval("shown"), other.eval("shown + shown"), other.eval("var had = 'later' in this; var later; had")].join();
other.later = 3;
out += ";" + [other.eval("var later; later"), delete other.had, "had" in other].join();
var arrow = other.eval("() => this");
out += ";" + [String(arrow), arrow() === other].join();
other.Map = 7;
out += ";" + [other.eval("Map"), other.eval("typeof Map")].join();
other.strict = function () { "use strict"; return this; };
var strict;
out += ";" + (other.eval("strict()") === undefined);
out += ";" + [new other.Function("return 1")(), new other.Function("a", "return 2").length].join();`,
  "gives a tagged template of a text its strings": `
other.tag = function (strings) { return strings; };
var first = other.eval("tag\`a\`"), second = other.eval("tag\`b\`");
out = [first[0], second[0], Object.isFrozen(first)].join();`,
};

const STOP = expect.stringMatching(/^__js_value_unsupported/);
/** What the compiler does not write: the program stops there, where another answer would be wrong. */
const STOPS: Readonly<Record<string, string>> = {
  "a name the Script binds and the other global object lacks": `var mine = 1; other.eval("mine");`,
  "a text that names a lexical binding, given to the program's own eval": `let mine = 1; globalThis.eval("mine");`,
  "a strict text": `other.eval("'use strict'; var leaked = 1; leaked");`,
  "a var that names its function": `other.eval("var named = function () {}; named");`,
  "a Script's var, which no delete removes": `$262.createRealm().evalScript("var kept = 1; kept");`,
  "that var where eval is given the text too": `
var host = $262.createRealm();
host.global.eval("var kept = 1; kept");
host.evalScript("var kept = 1; kept");`,
  "a var of a global object that takes none": `Object.preventExtensions(other); other.eval("var late = 1; late");`,
  "a function whose name a built-in has": `other.eval("function parseInt() {} 1");`,
  "a function whose name is read-only": `Object.defineProperty(other, "fixed", { value: 1 }); other.eval("function fixed() {} 1");`,
  "a var whose name the program's prototypes have": `other.Object.prototype.known = 1; other.eval("var known; known");`,
  "a Function text that names a replaced built-in": `other.Map = 7; new other.Function("return Map");`,
  "a second evaluation of a text with a tagged template": `
other.tag = String.raw;
for (var i = 0; i < 2; i++) other.eval("tag\`a\`");`,
  "a passed undefined no text of that count has": `var none; new other.Function("a"); new other.Function("a", none);`,
  "super() of a built-in without a prototype by another realm's new.target": `
var C = new other.Function();
C.prototype = null;
class List extends Array {}
Reflect.construct(List, [], C);`,
};

describe("#9218 the realm of functions and of code given as text", () => {
  for (const [title, body] of Object.entries(CASES)) it(title, () => agreesInTwoRealms(body), SLOW);

  for (const [title, body] of Object.entries(STOPS))
    it(`stops at ${title}`, async () => expect(await stopOf(OTHER + body)).toContainEqual(STOP), SLOW);
});
