// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9073) ArraySpeciesCreate on the Prepared path where a Proxy is involved: the species constructs a proxy, whose
// elements the algorithms define by its trap, or the species is a proxy, constructed by its [[Construct]]. Each
// program's printed lines against node's.
import { afterEach, describe, it } from "vitest";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(yieldToRpc);

const LOGGING_SPECIES = `
function logged(length) {
  print("construct " + length);
  return new Proxy([], {
    defineProperty: function (t, key, d) { print("define " + key + " " + d.value); return Reflect.defineProperty(t, key, d); },
    set: function (t, key, value, r) { print("set " + key + " " + value); return Reflect.set(t, key, value, r); }
  });
}
function withSpecies(array) {
  array.constructor = {};
  array.constructor[Symbol.species] = logged;
  return array;
}
`;

describe("#9073 ArraySpeciesCreate with a Proxy", { timeout: 300_000 }, () => {
  it("defines the copied elements of slice, splice and concat on the species' proxy", () =>
    printsAsNode(`${LOGGING_SPECIES}
print(withSpecies([1, , 3, 4]).slice(0, 3).length);
var spliced = withSpecies([5, 6, 7]);
print(spliced.splice(1, 2).length + " " + spliced.length);
print(withSpecies([1, 2]).concat([3], 4).length);
`));

  it("defines the elements of map, filter, flat and flatMap on the species' proxy", () =>
    printsAsNode(`${LOGGING_SPECIES}
print(withSpecies([1, , 3]).map(function (v) { return v * 2; }).length);
print(withSpecies([1, 2, 3, 4]).filter(function (v) { return v % 2 === 0; }).length);
print(withSpecies([1, [2, [3]]]).flat(2).length);
print(withSpecies([1, 2]).flatMap(function (v) { return [v, v]; }).length);
`));

  it("throws the TypeError of a trap that refuses, and the trap's own exception", () =>
    printsAsNode(`
function refusing() { return new Proxy([], { defineProperty: function () { return false; } }); }
function throwing() { return new Proxy([], { defineProperty: function (t, key) { throw "stop at " + key; } }); }
function withSpecies(array, species) {
  array.constructor = {};
  array.constructor[Symbol.species] = species;
  return array;
}
try { withSpecies([1], refusing).map(function (v) { return v; }); } catch (e) { print(e instanceof TypeError); }
try { withSpecies([1, 2], refusing).slice(); } catch (e) { print(e instanceof TypeError); }
try { withSpecies([1, 2], throwing).filter(function () { return true; }); } catch (e) { print(e); }
`));

  it("constructs a species that is a proxy through its construct trap, or forwards to its target", () =>
    printsAsNode(`
function Made(length) { this.length = 0; this.made = length; }
var forwarding = [1, 2, 3];
forwarding.constructor = {};
forwarding.constructor[Symbol.species] = new Proxy(Made, {});
var out = forwarding.slice(1);
print(out.made + " " + out.length + " " + out[0] + " " + (out instanceof Made));
var trapped = [4, 5];
trapped.constructor = {};
trapped.constructor[Symbol.species] = new Proxy(Made, {
  construct: function (target, args, newTarget) { print("construct " + args.join() + " " + (newTarget === trapped.constructor[Symbol.species])); return new target(args[0]); }
});
print(trapped.map(function (v) { return v + 1; })[1]);
var notConstructor = [1];
notConstructor.constructor = {};
notConstructor.constructor[Symbol.species] = new Proxy({}, {});
try { notConstructor.filter(function () { return true; }); } catch (e) { print(e instanceof TypeError); }
var revocable = Proxy.revocable(Made, {});
revocable.revoke();
notConstructor.constructor[Symbol.species] = revocable.proxy;
try { notConstructor.map(function (v) { return v; }); } catch (e) { print(e instanceof TypeError); }
`));

  it("keeps the length past 2^53 - 1 that splice hands the species, as test262 does", () =>
    printsAsNode(`
var lengths = [];
var array = ["a", , "b"];
array.constructor = {};
array.constructor[Symbol.species] = function (n) {
  lengths.push(n);
  return new Proxy([], { defineProperty: function (t, key, d) { print("define " + key); if (key === "2") throw "stop"; return Reflect.defineProperty(t, key, d); } });
};
var source = new Proxy(array, { get: function (t, key, r) { return key === "length" ? 2 ** 53 + 2 : Reflect.get(t, key, r); } });
try { Array.prototype.splice.call(source, 0, 2 ** 53 + 4); } catch (e) { print(e); }
print(lengths[0] === 2 ** 53 - 1);
`));
});
