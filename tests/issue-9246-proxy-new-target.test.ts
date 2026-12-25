// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Reflect.construct of a target that is no proxy, with a proxy as newTarget, on the Prepared path.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = { timeout: 60_000 };
/** `spied(fn, prototype)`: a proxy of `fn` whose `get` trap logs the key and answers `prototype`. */
const SPIED = `var log = [];
function spied(fn, prototype) {
  return new Proxy(fn, { get: function (t, k) { log.push(k); return k === "prototype" ? prototype : t[k]; } });
}
var custom = { x: 42 };
`;

it("reads the prototype of a built-in's object from the proxy, once", SLOW, () =>
  agreesWithNode(
    `${SPIED}var made = [Reflect.construct(AggregateError, [[]], spied(function () {}, custom)),
  Reflect.construct(Error, ["m"], spied(function () {}, custom)), Reflect.construct(Array, [1, 2], spied(function () {}, custom))];
var out = made.map(function (o) { return o.x + ":" + (Object.getPrototypeOf(o) === custom); }).join() + log.join();`,
    false,
    runnerOptions(),
  ),
);

it("falls back to the built-in's own prototype where the proxy answers a primitive", SLOW, () =>
  agreesWithNode(
    `${SPIED}var out = [undefined, null, 42, "s", true].map(function (value) {
  return Object.getPrototypeOf(Reflect.construct(AggregateError, [[]], spied(function () {}, value))) === AggregateError.prototype;
}).join();`,
    false,
    runnerOptions(),
  ),
);

it("reads the prototype of a program function's object from the proxy, which is its new.target", SLOW, () =>
  agreesWithNode(
    `${SPIED}var seen; function F(a) { seen = new.target; this.a = a; }
var proxy = spied(function () {}, custom); var o = Reflect.construct(F, [7], proxy);
var out = [o.a, o.x, seen === proxy, log.join()].join();`,
    false,
    runnerOptions(),
  ),
);

it("is a TypeError for a proxy of no constructor", SLOW, () =>
  agreesWithNode(
    `${SPIED}var out = ""; try { Reflect.construct(Error, [], spied(function () { return 1; }.bind.call, custom)); }
catch (e) { out = e.constructor.name; }
try { Reflect.construct(Error, [], spied(() => 1, custom)); } catch (e) { out += e.constructor.name + log.join(); }`,
    false,
    runnerOptions(),
  ),
);
