// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8685 — an ordinary object whose [[Prototype]] is a function on the Prepared path: `new F()` with a function as
// `F.prototype`, and `Object.create(fn)`. Every walk of the object's chain goes through the function.
import { afterEach, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { functionTypedOf } from "../src/ir/dynamic/source-dynamic-contracts.js";
import { programObjects } from "../src/ir/objects/source-plain-objects.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

const agrees = (name: string, source: string) =>
  it(name, async () => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);

agrees(
  "a read finds the function's properties, its own and Function.prototype's",
  `function P(a, b) {} P.type = "m";
function F() { this.x = 1; } F.prototype = P;
var o = new F(), c = Object.create(P, { b: { value: 2, enumerable: true } }), k = "na";
k += "me";
var out = [o.type, o.x, o.name, o.length, o.nope, typeof o, o[k], "type" in o, "length" in o, "zz" in o,
  typeof o.call, o.apply === Function.prototype.apply, c.type, c.b, Object.keys(c).join(),
  Object.prototype.hasOwnProperty.call(o, "type"), Object.prototype.toString.call(o)].join();`,
);

agrees(
  "getPrototypeOf, instanceof and isPrototypeOf follow the link, and keep it when F.prototype changes",
  `function P() {} P.t = 1;
function F() {} F.prototype = P;
var o = new F(), q = Object.create(o);
var out = [Object.getPrototypeOf(o) === P, o instanceof F, q instanceof F, o instanceof P, o instanceof Function,
  o instanceof Object, P.isPrototypeOf(q), Function.prototype.isPrototypeOf(o), o.isPrototypeOf(q)].join();
F.prototype = { t: 2 };
var n = new F();
F.prototype = Function.prototype;
var m = new F();
out += [o instanceof F, o.t, n.t, m.t, Object.getPrototypeOf(m) === Function.prototype, m.length, m.name === ""].join();`,
);

agrees(
  "a write makes an own property, unless the function's is read-only or a setter",
  `function P() {} P.a = 1;
Object.defineProperty(P, "g", { get: function () { return this.x; }, set: function (v) { this.x = v * 2; } });
Object.defineProperty(P, "ro", { value: 1 });
function F() { this.a = 2; this.ro = 5; this.name = "n"; this.g = 4; } F.prototype = P;
var o = new F();
var out = [o.a, P.a, o.ro, o.name, o.g, P.x, Object.keys(o).join()].join();`,
);

agrees(
  "strict code throws for the read-only ones",
  `"use strict";
function P() {}
var o = Object.create(P), out = "";
try { o.name = "n"; out += "no"; } catch (e) { out += e instanceof TypeError; }
try { o.length = 1; out += "no"; } catch (e) { out += e instanceof TypeError; }
o.q = 1; out += o.q;`,
);

agrees(
  "for-in lists the function's enumerable properties after the object's own, once",
  `function P() {} P.a = 1; P.b = 2;
var o = Object.create(P), q = Object.create(o), out = "";
o.c = 3; o.a = 9; q.d = 4;
for (var k in q) out += k + q[k] + ";";`,
);

agrees(
  "a change of the function shows on the object",
  `function P() {}
function F() {} F.prototype = P;
var o = new F();
P.late = 1;
var out = "" + o.late;
out += delete o.late; delete P.late; out += o.late;
delete P.name; out += typeof o.name + o.name.length;`,
);

agrees(
  "the object is not callable",
  `function P() { return 1; }
function F() {} F.prototype = P;
var o = new F(), out = "";
function t(f) { try { f(); out += "no"; } catch (e) { out += e instanceof TypeError; } }
t(function () { o(); }); t(function () { o.call(); }); t(function () { o.apply(); }); t(function () { o.bind(); });
t(function () { new o(); });
out += ({}) instanceof o;
try { ({}) instanceof {}; out += "no"; } catch (e) { out += e instanceof TypeError; }`,
);

agrees(
  "a bound function, a built-in, a function from Function() and an arrow as the prototype",
  `function P(a) {}
var B = P.bind(null); B.t = 1;
var A = (a, b) => a, D = Function();
var b = Object.create(B), m = Object.create(Math.max), a = Object.create(A), d = Object.create(D);
var out = [b.t, b.length, Object.getPrototypeOf(b) === B, m.name, m.length, a.length, d.length, d instanceof Function].join();`,
);

agrees(
  "the constructor is Function, where the realm holds it",
  `function P() {}
var root = Object.prototype, o = Object.create(P), out = String(o.constructor === Function);`,
);

agrees(
  "generator functions keep their chain beside such an object",
  `function P() {} P.t = 1;
function* g() { yield 1; }
var o = Object.create(P), G = Object.getPrototypeOf(g);
var out = [o.t, Object.getPrototypeOf(G) === Function.prototype, G instanceof Function, typeof g.call].join();`,
);

const aborts = (name: string, source: string, reason: string) =>
  it(name, () => abortsAtRunTime(source, runnerOptions(), reason, freshRealmOut).then(() => undefined), SLOW);

aborts(
  "a member of Function.prototype the realm lacks is not answered from Object.prototype",
  `function P() {}
var root = Object.prototype, o = Object.create(P), out = String(o.constructor === Object);`,
  "member read 'constructor' of an object that inherits Function.prototype's",
);

aborts(
  "V8's own `arguments` of a sloppy function is not answered",
  `function P() {}
var o = Object.create(P), out = String(o.arguments);`,
  "a function's own arguments object, inherited",
);

it("only a program that gives an object a function as its prototype holds the link", () => {
  const gives = (source: string) => {
    const { checker, sourceFiles } = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
    const globals = {
      isPristineGlobal: pristineBuiltinGlobal(checker, sourceFiles),
      foldsBuiltinMember: foldsBuiltinMember(checker, sourceFiles),
    };
    const lane = { functionTyped: functionTypedOf(checker) };
    return programObjects(sourceFiles, false, globals, undefined, undefined, undefined, lane).functionPrototypes;
  };
  const F = "function F() {} function P() {} ";
  expect(gives(`${F}F.prototype = P;`)).toBe(true);
  expect(gives(`${F}F["prototype"] = Function.prototype;`)).toBe(true);
  expect(gives(`${F}var o = Object.create(Math.random() ? P : null);`)).toBe(true);
  expect(gives(`${F}F.prototype = { m: P }; F.prototype.m = P; var o = Object.create(P.prototype);`)).toBeUndefined();
});
