// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8684) The Promise built-ins read a proxy by its `get` trap on the Prepared path, each program's printed lines
// against node's. `traced` prints every key a built-in reads, so a missing, extra or misplaced read shows.
import { afterEach, describe, it } from "vitest";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(yieldToRpc);

const TRACED = `
function traced(name, target) {
  return new Proxy(target, { get: function (t, key) { print(name + " " + String(key)); return t[key]; } });
}
`;

describe("#8684 the Promise built-ins on a proxy", { timeout: 300_000 }, () => {
  it("resolves with a proxy: adopts a thenable, fulfils without a callable then, rejects where the trap throws", () =>
    printsAsNode(`${TRACED}
var plain = new Proxy({ a: 1 }, {});
Promise.resolve(1).then(function () { return plain; }).then(function (v) { print(v === plain); });
Promise.resolve(traced("thenable", { then: function (resolve) { print("called"); resolve(5); } })).then(print);
new Promise(function (resolve) { resolve(traced("no function", { then: 3 })); }).then(function () { print("fulfilled"); });
new Promise(function (resolve) { resolve(new Proxy({}, { get: function () { throw 7; } })); })
  .then(null, function (e) { print("rejected " + e); });
Promise.resolve({ then: new Proxy(function (resolve) { resolve(8); }, {}) }).then(print);
print("sync");
`));

  it("takes the then of a proxy of a promise, which is no promise", () =>
    printsAsNode(`${TRACED}
Promise.resolve(1).then(function () { return traced("promise", Promise.resolve(3)); })
  .then(print, function (e) { print(e instanceof TypeError); });
print("sync");
`));

  it("invokes then on a proxy and reads constructor and @@species of a proxy", () =>
    printsAsNode(`${TRACED}
print(Promise.prototype.catch.call(traced("receiver", { then: function (a, b) { return b(1); } }), function (x) { return x + 1; }));
Promise.resolve(1).finally(function () { return traced("cleanup", { then: function (resolve) { resolve(2); } }); }).then(print);
var promise = Promise.resolve(4);
promise.constructor = traced("constructor", Promise);
promise.then(print);
print(Promise.resolve(promise) === promise);
`));

  it("constructs a species or a receiver that is a proxy, or refuses one that is no constructor", () =>
    printsAsNode(`
function K(executor) { print("construct"); return new Promise(executor); }
K.resolve = function (value) { return Promise.resolve(value); };
function withSpecies(value, species) {
  var constructor = {};
  constructor[Symbol.species] = species;
  value.constructor = new Proxy(constructor, {});
  return value;
}
withSpecies(Promise.resolve(1), new Proxy(K, {})).then(print);
withSpecies(Promise.resolve(2), new Proxy(K, { construct: function (t, args) { print(args.length); return new t(args[0]); } })).then(print);
try { withSpecies(Promise.resolve(3), new Proxy({}, {})).then(print); } catch (e) { print(e instanceof TypeError); }
Promise.all.call(new Proxy(K, {}), [4, 5]).then(function (values) { print(values.join()); });
function Buffer(length) { print(length); return new ArrayBuffer(length); }
print(withSpecies(new ArrayBuffer(8), new Proxy(Buffer, {})).slice(2).byteLength);
`));

  it("splits a RegExp whose species is a proxy of no constructor: a TypeError", () =>
    printsAsNode(`
function split(species) {
  var re = /a/, constructor = {};
  constructor[Symbol.species] = species;
  re.constructor = constructor;
  try { print(re[Symbol.split]("bab").join()); } catch (e) { print(e.name); }
}
split(new Proxy({}, {}));
split(new Proxy(() => 1, {}));
split({});
`));

  it("reads the then of a proxy that resolve answers by its trap", () =>
    printsAsNode(`
function P(executor) { executor(function () {}, function () {}); }
P.resolve = function (value) { return value; };
var get = function (target, key) { print("get " + String(key)); return target[key]; };
Promise.race.call(P, [new Proxy({ then: function () { print("then called"); } }, { get: get })]);
`));
});
