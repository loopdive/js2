// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8589 — Function.prototype[@@hasInstance] and Array.prototype[@@unscopables] on the Prepared path. The realm holds
// each wherever the program reads its key: @@hasInstance is OrdinaryHasInstance (the walk `instanceof` takes), and
// `instanceof` calls a program's own @@hasInstance; @@unscopables is a null-prototype object of `true` data
// properties. In a program that may patch Array.prototype or Object.prototype, a destructuring declaration over an
// array literal takes the iterator protocol, and one over an object literal does where a key is missing. A pattern
// over any other source reads it as a dynamic value.
import { describe, it } from "vitest";

import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#8589 Function.prototype[@@hasInstance], Array.prototype[@@unscopables]", () => {
  it(
    "@@hasInstance: OrdinaryHasInstance over this, bound targets, non-callable this, non-object prototype",
    () =>
      agreesWithNode(
        `var out = "";
var h = Function.prototype[Symbol.hasInstance];
var d = Object.getOwnPropertyDescriptor(Function.prototype, Symbol.hasInstance);
out += typeof h + h.name + h.length + d.writable + d.enumerable + d.configurable + ",";
var F = function () {};
var o = new F();
out += F[Symbol.hasInstance](o) + F[Symbol.hasInstance](Object.create(o)) + F[Symbol.hasInstance]({}) + ",";
out += F[Symbol.hasInstance]() + F[Symbol.hasInstance](1) + F[Symbol.hasInstance]("s") + ",";
out += h.call() + h.call({}, o) + h.call(F.bind(), o) + ",";
F.prototype = 3;
try { h.call(F, o); } catch (e) { out += e instanceof TypeError; }
out += h.call(F, 2);`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "(#8541) instanceof beside a proxy and an own-key list takes the realm's own @@hasInstance, which no read names",
    () =>
      agreesWithNode(
        `var out = "" + Object.keys({ a: 1 }).length;
var proxy = new Proxy({ cause: "p" }, {});
out += proxy.cause;
try { throw new EvalError("b"); } catch (x) { out += x.message + (x instanceof EvalError) + (x instanceof TypeError); }
function Made() {}
out += new Made() instanceof Made;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "instanceof calls a program's @@hasInstance and keeps the realm's own as OrdinaryHasInstance",
    () =>
      agreesWithNode(
        `var out = "";
var F = function () {};
var o = new F();
var C = {};
C[Symbol.hasInstance] = function (v) { out += (this === C) + "" + (v === o); return 1; };
var r = o instanceof C;
out += r + ",";
out += (o instanceof F) + (o instanceof F.bind()) + ({} instanceof F) + (F instanceof Function) + ",";
var N = { };
N[Symbol.hasInstance] = Function.prototype[Symbol.hasInstance];
out += (o instanceof N);
try { o instanceof {}; } catch (e) { out += e instanceof TypeError; }`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "instanceof a function bound twice is the named run-time abort",
    async () => {
      await abortsAtRunTime(
        `var F = function () {}; var B = F.bind().bind(); var r = new F() instanceof B; var k = Symbol.hasInstance;`,
        runnerOptions(),
        "instanceof a function bound twice",
      );
    },
    SLOW,
  );

  it(
    "@@unscopables: a null-prototype object of writable, enumerable, configurable `true` properties",
    () =>
      agreesWithNode(
        `var out = "";
var u = Array.prototype[Symbol.unscopables];
var d = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.unscopables);
out += (Object.getPrototypeOf(u) === null) + d.writable + d.enumerable + d.configurable + ",";
out += Object.keys(u).join(" ") + ",";
var f = Object.getOwnPropertyDescriptor(u, "flat");
out += f.value + f.writable + f.enumerable + f.configurable + u.copyWithin + (u.map === undefined) + ",";
u.extra = 1;
delete u.at;
out += u.extra + Object.keys(u).length;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a literal array pattern in a program that deletes Array.prototype[@@iterator] throws the TypeError",
    () =>
      agreesWithNode(
        `var out = "";
var saved = Array.prototype[Symbol.iterator];
delete Array.prototype[Symbol.iterator];
try { (function () { const [x, y] = [1, 2]; out += x + y; })(); } catch (e) { out += e instanceof TypeError; }
try { (function () { let [x] = [1]; out += x; })(); } catch (e) { out += e instanceof TypeError; }
Array.prototype[Symbol.iterator] = saved;
(function () { var [a, b] = [3, 4]; out += a + b; })();`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it.each([
    [
      "an object pattern over an object literal, Array.prototype patched",
      `Array.prototype.extra = 1;
function f() { var { r } = { r: 3 }; return r; }
var out = "" + f();
delete Array.prototype.extra;`,
    ],
    [
      "an object pattern over an object literal, Object.prototype patched, every key present",
      `Object.prototype.extra = 1;
function f() { let { r } = { r: 3 }; return r; }
var out = "" + f();
delete Object.prototype.extra;`,
    ],
    [
      "an object pattern over an object literal, Object.prototype patched, a missing key it owns",
      `Object.prototype.extra = 1;
function f() { var { r, extra } = { r: 3 }; return r + "," + extra; }
var out = f();
delete Object.prototype.extra;`,
    ],
    [
      "a program that names Symbol and patches Array.prototype",
      `var s = Symbol("q");
Array.prototype.extra = 1;
function f() { var { r } = { r: 3 }; return r + String(s.description); }
var out = f();
delete Array.prototype.extra;`,
    ],
    [
      "array and object patterns, holes, defaults and rest under an Object.prototype key",
      `var out = "";
Object.prototype.zz = 7;
var { a, zz, q = 5 } = { a: 1 };
out += a + "," + zz + "," + q + ",";
var [x, , y = 9, ...rest] = [1, 2, undefined, 4, 5];
out += x + "," + y + "," + rest.join("|") + ",";
var { b: { c }, d: [e] } = { b: { c: 3 }, d: [4] };
out += c + e;
delete Object.prototype.zz;`,
    ],
    [
      "function-level and for-head patterns and a hole under an Array.prototype key",
      `var out = "";
Array.prototype.extra = 1;
function f() { const [p, q] = [1, 2]; let { r, s } = { r: 3, s: 4 }; return p + q + r + s; }
out += f();
for (var [i, j] = [0, 10]; i < 2; i++) out += j;
var [h1, h2] = [, 2];
out += h1 + "" + h2;
delete Array.prototype.extra;`,
    ],
    [
      "a hole reads an index Array.prototype owns",
      `Array.prototype[1] = "proto";
var [h1, h2] = [0, , 2];
var out = h1 + "" + h2;
delete Array.prototype[1];`,
    ],
    [
      "a replaced Array.prototype[@@iterator] runs for a literal array pattern",
      `var saved = Array.prototype[Symbol.iterator];
var n = 0;
Array.prototype[Symbol.iterator] = function () { n++; return saved.call(this); };
var [a, b] = [1, 2];
var out = "" + (a + b + n);
Array.prototype[Symbol.iterator] = saved;`,
    ],
    [
      "a function-level pattern over a variable, Object.prototype patched",
      `Object.prototype.extra = 1;
function f() { var o = { r: 3 }; let { r } = o; return r; }
var out = "" + f();
delete Object.prototype.extra;`,
    ],
    [
      "a function-level const and let pattern over a variable",
      `function f() { var o = { r: 3 }; const { r } = o; let { s = 2 } = o; var [t] = [o.r]; return r + s + t; }
var out = "" + f();`,
    ],
  ])("destructuring agrees: %s", (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);
});
