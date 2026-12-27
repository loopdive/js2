// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watFunction } from "./helpers/wat-functions.js";

const head = `
var out = "";
function show(read) { var v; try { v = read(); } catch (e) { v = e.name; } out += typeof v + JSON.stringify(v) + ";"; }
`;

const programs: Record<string, string> = {
  "methods of prototypes": `${head}
var has = Object.prototype.hasOwnProperty, listed = {}.propertyIsEnumerable, tag = Object.prototype.toString;
var slice = Array.prototype.slice, push = [].push, concat = [].concat, join = Array.prototype.join, map = [].map;
var text = Function.prototype.toString; var lower = String.prototype.toLowerCase, cut = "".slice, at = "".charAt;
var arrayLike = { length: 3, 0: "a", 1: "b", 2: "c" };
var values = [undefined, null, true, 1.5, "abc", [1, , 3], arrayLike, function f(a) {}, /x/g, new Date(0), new Error("e")];
for (var v of values) {
  show(() => has.call(v, "length")); show(() => has.call(v, 1)); show(() => has.call(v)); show(() => listed.call(v, 0));
  show(() => tag.call(v)); show(() => slice.call(v)); show(() => slice.call(v, 1)); show(() => slice.call(v, -2, -1));
  show(() => join.call(v, "+")); show(() => concat.call(v, 1, [2]).length); show(() => map.call(v, (x, i) => i + String(x)));
  show(() => text.call(v)); show(() => lower.call(v)); show(() => cut.call(v, 1)); show(() => at.call(v, "1"));
}
show(() => push.call(arrayLike, "d", "e")); show(() => arrayLike);
(function () { show(() => slice.call(arguments, 1)); show(() => has.call(arguments, 2)); })(1, 2, "x");`,
  "functions of Object": `${head}
var isArray = Array.isArray, keys = Object.keys || own, assign = Object.assign, own = Object.getOwnPropertyNames;
const { hasOwn, freeze, isFrozen, getPrototypeOf: parent } = Object;
var apply = typeof Reflect === "object" && Reflect.apply;
for (let v of [undefined, null, 2.5, "ab", [1, 2], { a: 1, b: 2 }]) {
  show(() => isArray(v)); show(() => keys(v)); show(() => own(v)); show(() => hasOwn(v, "a")); show(() => isFrozen(freeze(v)));
  show(() => assign({ z: 1 }, v)); show(() => parent(v) === null); show(() => parent(v) === Array.prototype);
  show(() => apply(isArray, null, [v])); show(() => apply(v, null, []));
}
show(() => isArray()); show(() => keys()); show(() => assign({}, { a: 1 }, null, { b: 2 })); show(() => keys.call(1, { q: 1 }));`,
  "functions of numbers and texts": `${head}
var { floor, max, min, round } = Math, trunc = Math.trunc ? Math.trunc : floor, chars;
const { parse, stringify } = JSON, { String: text, Number: number } = globalThis, { from, of } = Array;
chars = String.fromCharCode;
for (let v of [undefined, null, 2.5, "ab", [1, 2], { a: 1 }]) {
  show(() => floor(v)); show(() => max(v, 1)); show(() => max(v)); show(() => round(v)); show(() => trunc(v));
  show(() => text(v)); show(() => number(v)); show(() => stringify(v));
}
show(() => floor()); show(() => max()); show(() => min(3, 1, 2)); show(() => text()); show(() => number());
show(() => chars(104, 105)); show(() => parse("[1,2]")); show(() => from(["a", "b"], (c) => c + c)); show(() => of(1, 2));
show(() => floor.call(null, 1.5));`,
  "names that say something else": `${head}
var has = Object.prototype.hasOwnProperty, own = { hasOwnProperty: function (k) { return "mine" + k + typeof this; } };
function check(has, o) { show(() => has.call(o, "a")); show(() => has(o)); }
check(has, { a: 1 }); check(own.hasOwnProperty, 1); check((a, b) => [a, b], 2); check(null, 3); check(Object.prototype.toString, 4);
check({ call: function (a, b) { return "call" + b; } }, 5);
var kept = has, [other] = [Object.prototype.propertyIsEnumerable]; has = other;
show(() => has.call([1], "length")); has = kept; show(() => has.call([1], "length"));
kept.call = function (o, k) { return "own call" + k; }; show(() => has.call([], "length")); delete kept.call;
var call = Function.prototype.call; Function.prototype.call = function (o, k) { return "replaced" + k; };
show(() => has.call([], "length")); Function.prototype.call = call; show(() => has.call([], "length"));
var order = ""; var key = { toString() { order += "key"; return "a"; } };
show(() => has.call((order += "this;", { a: 1 }), (order += "argument;", key))); show(() => order);
function Base(a) { this.a = a; } function Derived(a) { Base.call(this, a); this.b = 1; } show(() => new Derived(2));`,
};

describe("#10031 built-in methods called through a value", () => {
  for (const backend of ["wasmgc", "linear"] as const)
    for (const [name, source] of Object.entries(programs))
      it(`${name} (${backend})`, async () => {
        await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
      });

  it("calls the shared function of the method, and only for a built-in's name", async () => {
    const source = `var out = ""; var has = Object.prototype.hasOwnProperty, { isArray } = Array, helpers = { twice: (x) => x + x };
      var twice = helpers.twice;
      function read(o, k) { return [has.call(o, k), isArray(o), twice(k)]; }
      out = JSON.stringify([read({ a: 1 }, "a"), read([], 0)]);`;
    const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(watFunction(wat!, "__borrowed:1:hasOwnProperty")).toBeTruthy();
    expect(watFunction(wat!, "__borrowed:1:isArray")).toBeTruthy();
    expect(wat).not.toContain("__borrowed:1:twice");
  });
});
