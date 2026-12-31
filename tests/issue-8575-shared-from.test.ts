// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8575) `Array.from` and `%TypedArray%.from` are one shared function each: every site and the realm's built-in caller
 * call it. The rows run the algorithm against node through both.
 */
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 90_000;
const [ARRAY_FROM, TYPED_ARRAY_FROM] = ["__array_from", "__typed_array_from"];

const SHOWN = `function shown(make) {
  try { var a = make(); return a.constructor.name + a.length + ":" + Array.prototype.join.call(a); }
  catch (e) { return e instanceof TypeError ? "TypeError" : "" + e; }
}
function twice(v, i) { return v * 2 + i; }`;

describe("#8575 a shared `from`", () => {
  it.each([
    [
      "Array.from of each kind of source, with and without a mapper",
      `${SHOWN}
var sources = [[1, 2], new Set([3, 4]), { length: 2, 0: 5, 1: 6 }, new Uint8Array([7, 8]), {}, undefined, null];
var out = "";
for (var i = 0; i < sources.length; i++) {
  out += shown(function () { return Array.from(sources[i]); }) + ";";
  out += shown(function () { return Array.from(sources[i], twice); }) + ";";
}`,
    ],
    [
      "%TypedArray%.from of each kind of source, with and without a mapper",
      `${SHOWN}
var sources = [[1, 300], new Set([3, 4]), { length: 2, 0: 5, 1: "6" }, new Int16Array([7, -8]), {}, undefined, null];
var out = "";
for (var i = 0; i < sources.length; i++) {
  out += shown(function () { return Uint8Array.from(sources[i]); }) + ";";
  out += shown(function () { return Float64Array.from(sources[i], twice); }) + ";";
}`,
    ],
    [
      "an absent and an undefined mapper, one that is not callable, and the mapper's this",
      `${SHOWN}
function own() { "use strict"; return typeof this === "object" ? this.k : this; }
var out = [
  shown(function () { return Array.from([1], undefined); }),
  shown(function () { return Array.from([1], 1); }),
  shown(function () { return Uint8Array.from([1], null); }),
  shown(function () { return Array.from([1], own, { k: 9 }); }),
  shown(function () { return Uint8Array.from([1], own, { k: 9 }); }),
  Array.from([1], own)[0] === undefined,
  shown(function () { return Array.from(); }),
].join("|");`,
    ],
    [
      "a source changed while its values are mapped or converted",
      `function item(change) { return { valueOf: function () { change(); return 5; } }; }
var list = [item(function () { list.length = 0; }), 2, 3];
var mapped = [1, 2, 3];
var like = { length: 3, 0: item(function () { like[1] = 9; }), 1: 2, 2: 3 };
var made = "" + new Uint8Array(list);
var out = [made, Uint8Array.from(mapped, function (v) { mapped.length = 1; return v; }), Uint8Array.from(like)].join("|");`,
    ],
    [
      "a constructor of the program and a this that is none",
      `${SHOWN}
function Made(n) { this.given = n; this.count = arguments.length; }
var a = Array.from.call(Made, { length: 1, 0: 7 }), b = Array.from.call(Made, [8, 9]);
var from = Uint8Array.from;
var out = [a.given, a.count, a[0], a.length, b.given, b.count, b[1], b.length,
  shown(function () { return Array.from.call({}, [1]); }),
  shown(function () { return from.call({}, [1]); }),
  shown(function () { return from([1]); })].join("|");`,
    ],
    [
      "a from of the program's own beside the realm's",
      `var own = { from: function (v) { return "own" + v; } };
function call(o, v) { return "" + o.from(v); }
var out = call(own, 1) + call(Array, [2, 3]) + call(Uint8Array, [4]);`,
    ],
  ])(
    "%s",
    async (_name, source) => {
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "is one function each, called by every site whatever its operand count and by a call through a value",
    async () => {
      const source = `function one(C, v) { return C.from(v); }
function two(C, v, f) { return C.from(v, f); }
var from = Array.from;
var out = "" + one(Array, [1]) + two(Uint8Array, [2], function (v) { return v; }) + from([3]);`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const wat = result.wat!;
      const shared = (names: readonly string[]) => names.filter((name) => /^__(typed_)?array_from$/.test(name)).sort();
      expect(shared(watFunctionNames(wat))).toEqual([ARRAY_FROM, TYPED_ARRAY_FROM]);
      // A site calls the function of its operand count, which every site with as many operands shares.
      for (const caller of ["__call:1:from", "__call:2:from"])
        expect(shared(watCallTargets(wat, watFunction(wat, caller)))).toEqual([ARRAY_FROM, TYPED_ARRAY_FROM]);
      const held = watFunctionNames(wat).filter((name) => /^__realm_builtin:.*Array\.from/.test(name));
      expect(held.length).toBeGreaterThan(0);
      for (const name of held) expect(shared(watCallTargets(wat, watFunction(wat, name)))).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "converts the elements in a program with a `Symbol` of its own (#8880)",
    async () => {
      await agreesWithNode(
        `function use(a) { return Uint8Array.from(a); }
function own(Symbol) { return Symbol; }
var out = "" + use([own(1), { valueOf: function () { return 2; } }]);`,
        true,
        runnerOptions(),
        freshRealmOut,
      );
    },
    SLOW,
  );
});
