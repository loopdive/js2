// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8586: Promise.withResolvers, and await-dictionary's Promise.allKeyed and Promise.allSettledKeyed, on the Prepared
 * path. node has no keyed combinators, so its side runs the proposal's steps written in JavaScript.
 */
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

/** The proposal's Promise.allKeyed and Promise.allSettledKeyed (PerformPromiseAllKeyed), for node. */
const KEYED_IN_NODE = `
const keyed = (settled) => function (promises) {
  const cap = Promise.withResolvers.call(this);
  try {
    const resolve = this.resolve;
    if (typeof resolve !== "function") throw new TypeError();
    if (Object(promises) !== promises) throw new TypeError();
    const keys = [], values = [];
    let remaining = 1;
    const done = () => {
      if (--remaining === 0) {
        const result = Object.create(null);
        keys.forEach((key, i) => { result[key] = values[i]; });
        cap.resolve(result);
      }
    };
    for (const key of Reflect.ownKeys(promises)) {
      const desc = Reflect.getOwnPropertyDescriptor(promises, key);
      if (!desc || !desc.enumerable) continue;
      const value = promises[key];
      const index = keys.push(key) - 1;
      values.push(undefined);
      const next = resolve.call(this, value);
      let called = false;
      const store = (wrap) => (x) => { if (!called) { called = true; values[index] = wrap(x); done(); } };
      remaining++;
      next.then(store((x) => (settled ? { status: "fulfilled", value: x } : x)),
        settled ? store((reason) => ({ status: "rejected", reason })) : cap.reject);
    }
    done();
  } catch (error) { cap.reject(error); }
  return cap.promise;
};
for (const [name, value] of [["allKeyed", keyed(false)], ["allSettledKeyed", keyed(true)]])
  Promise[name] = Object.defineProperty(value, "name", { value: name });
`;

it(
  "Promise.withResolvers answers a plain object of the capability of its this",
  async () =>
    printsAsNode(`var r = Promise.withResolvers();
print(Object.keys(r).join() + (Object.getPrototypeOf(r) === Object.prototype) + (r.promise instanceof Promise) + Promise.withResolvers.length);
r.promise.then(function (v) { print("value " + v); });
r.resolve(1); r.reject(2);
var q = Promise.withResolvers();
q.promise.then(null, function (e) { print("reason " + e); });
q.reject(3);
function C(executor) { this.made = 1; executor(function (v) { print("C " + v); }, function () {}); }
var c = Promise.withResolvers.call(C);
print(c.promise instanceof C); c.resolve("own");
[undefined, 86, "string", {}].forEach(function (ctor) {
  try { Promise.withResolvers.call(ctor); } catch (e) { print("this " + (e instanceof TypeError)); }
});`),
  SLOW,
);

// `instanceof` in a program that names Symbol and lists the own keys of any value traps (the issue file's limits).
it(
  "Promise.allKeyed resolves with an object of the values under their keys, or rejects with the first reason",
  async () =>
    printsAsNode(
      `var late; var s = Symbol("s");
var input = { b: new Promise(function (r) { late = r; }), a: 1, 2: Promise.resolve("two"), [s]: "sym" };
Object.defineProperty(input, "hidden", { value: Promise.reject("hidden"), enumerable: false });
input.hidden.then(null, function () {});
Promise.allKeyed(input).then(function (v) {
  print(Object.keys(v).join() + v.a + v.b + v[2] + v[s] + ("hidden" in v) + (Object.getPrototypeOf(v) === null));
  var d = Object.getOwnPropertyDescriptor(v, "b"); print("" + d.writable + d.enumerable + d.configurable);
});
late("late");
Promise.allKeyed({}).then(function (v) {
  print("empty " + Object.keys(v).length);
  try { print("text " + v); } catch (e) { print("no conversion " + (e.constructor === TypeError)); }
});
Promise.allKeyed({ a: 1, b: Promise.reject("no") }).then(null, function (e) { print("reason " + e); });
Promise.allKeyed({ get a() { throw "getter"; } }).then(null, function (e) { print(e); });
[undefined, null, 1, "ab", true].forEach(function (v) {
  Promise.allKeyed(v).then(null, function (e) { print("no object " + (e.constructor === TypeError)); });
});
print(Promise.allKeyed.name + Promise.allKeyed.length);`,
      undefined,
      KEYED_IN_NODE,
    ),
  SLOW,
);

it(
  "Promise.allSettledKeyed resolves with each settlement; a key deleted by an earlier step is skipped",
  async () =>
    printsAsNode(
      `var input = { a: Promise.resolve(1), b: Promise.reject("no"), get c() { delete input.d; return 3; }, d: 4, e: 5 };
Promise.allSettledKeyed(input).then(function (v) {
  Object.keys(v).forEach(function (k) { print(k + v[k].status + (v[k].status === "fulfilled" ? v[k].value : v[k].reason)); });
  print(Object.keys(v.a).join() + Object.keys(v.b).join());
});
function thenable(twice) { return { then: function (ok, no) { ok(1); if (twice) { ok(2); no(3); } } }; }
Promise.allSettledKeyed({ x: thenable(true), y: thenable(false) }).then(function (v) { print(v.x.value + v.y.value); });
print(Promise.allSettledKeyed.name + Promise.allSettledKeyed.length);`,
      undefined,
      KEYED_IN_NODE,
    ),
  SLOW,
);

it(
  "a keyed combinator visits a proxy by its traps, and reads nothing inherited",
  async () =>
    printsAsNode(
      `var log = [];
var input = new Proxy({ a: 1, b: Promise.resolve(2) }, {
  ownKeys: function (t) { log.push("keys"); return Reflect.ownKeys(t); },
  getOwnPropertyDescriptor: function (t, k) { log.push("own " + k); return Reflect.getOwnPropertyDescriptor(t, k); },
  get: function (t, k) { log.push("get " + k); return t[k]; },
});
Promise.allKeyed(input).then(function (v) { print(v.a + v.b + log.join()); });
Promise.allSettledKeyed(new Proxy({}, { ownKeys: function () { throw "trap"; } })).then(null, function (e) { print(e); });
var heir = Object.create({ inherited: 1 }); heir.own = 2;
Promise.allKeyed(heir).then(function (v) { print(Object.keys(v).join()); });`,
      undefined,
      KEYED_IN_NODE,
    ),
  SLOW,
);

it(
  "the elements of a TypedArray, whose index keys the realm does not list (#8174), are the run-time abort by name",
  async () => {
    const node = (body: string) => new Function(KEYED_IN_NODE + body)();
    const frame = await abortsAtRunTime(`Promise.allKeyed(new Uint8Array([7, 8]));`, runnerOptions(), undefined, node);
    expect(frame).toContain("typed-array-internal-method-the-realm-does-not-model");
  },
  SLOW,
);

it(
  "a combinator and for-of over a primitive: a string's characters, else the TypeError",
  async () =>
    printsAsNode(`var statics = ["all", "allSettled", "any", "race"];
[1, true, Symbol("s"), {}, null].forEach(function (v) {
  statics.forEach(function (name) {
    Promise[name](v).then(function () { print("resolved"); }, function (e) { print(name + (e instanceof TypeError)); });
  });
  try { for (var x of v) print("step"); } catch (e) { print("for-of " + (e instanceof TypeError)); }
});
Promise.all("xyz").then(function (v) { print(v.join()); });
Promise.any("xyz").then(function (v) { print(v); });
Number.prototype.extra = 1;
Promise.all(5).then(null, function (e) { print("held prototype " + (e instanceof TypeError)); });`),
  SLOW,
);

it(
  "then of a primitive is what the program defines on its prototype",
  async () =>
    printsAsNode(`Number.prototype.then = function (ok) { "use strict"; if (ok) ok("then of " + typeof this + (this + 1)); };
function C(executor) { executor(function (v) { print("C " + v.join()); }, function (e) { print("C rejects " + (e instanceof TypeError)); }); }
C.resolve = function (v) { return v; };
Promise.all.call(C, [1, 2]);
Promise.all.call(C, ["a"]);
Promise.all.call(C, [null]);
print(Promise.prototype.catch.call(5) === undefined);
delete Number.prototype.then;`),
  SLOW,
);
