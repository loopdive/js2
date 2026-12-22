// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8589 — Function.prototype[@@hasInstance] and Array.prototype[@@unscopables] on the Prepared path. The realm holds
// each wherever the program reads its key: @@hasInstance is OrdinaryHasInstance (the walk `instanceof` takes), and
// `instanceof` calls a program's own @@hasInstance; @@unscopables is a null-prototype object of `true` data
// properties. A literal destructuring declaration in a program that may patch Array.prototype takes the iterator
// protocol.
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
});
