// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  nodeOut,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

const PRELUDE = `
  function B(value) { return BigInt(value); }
  function text(array) { var s = ""; for (var i = 0; i < array.length; i++) s += (i ? "," : "") + String(array[i]); return s; }
  function thrown(f) { try { f(); return "none"; } catch (e) { return e.constructor.name; } }
`;

it(
  "a program that starts with a BigInt array",
  async () => {
    await agrees(`var a = new BigUint64Array(2); a[1] = BigInt(-1); var out = String(a[0]) + String(a[1]) + a.length;
      function unused() {}`);
    await agrees(`var a = new BigInt64Array(2); var out = typeof a[0] + String(a[1]);`);
  },
  SLOW,
);

const CASES: Readonly<Record<string, string>> = {
  "an element wraps modulo 2^64, read signed": `var a = new BigInt64Array(8);
    ["18446744073709551615", "9223372036854775808", "-9223372036854775809", "-36893488147419103233",
     "-9223372036854775808", "-18446744073709551616", "9223372036854775807", "340282366920938463463374607431768211457"]
      .forEach(function (n, i) { a[i] = B(n); });
    var out = text(a);`,
  "an element wraps modulo 2^64, read unsigned": `var a = new BigUint64Array(6);
    ["-1", "18446744073709551621", "9223372036854775808", "-9223372036854775809", "4294967296", "-18446744073709551617"]
      .forEach(function (n, i) { a[i] = B(n); });
    var out = text(a) + (a[0] === B("18446744073709551615")) + (a[4] === B("4294967296"));`,
  "the bytes, little-endian, and views on one buffer": `var a = new BigInt64Array(2); a[1] = B("-1311768467463790320");
    var out = new Uint8Array(a.buffer).join() + "|" + text(new BigUint64Array(a.buffer, 8, 1)) + "|" +
      new BigInt64Array(a.buffer, 8).byteOffset + thrown(function () { new BigInt64Array(a.buffer, 4); });`,
  "ToBigInt of what is constructed": `var out = text(new BigInt64Array([B(1), true, "7", " ", [3],
      { valueOf: function () { return B(9); } }, { toString: function () { return "12"; } }]))
      + [1, undefined, null, Symbol("s"), "x", { valueOf: function () { return 1; } }]
        .map(function (v) { return thrown(function () { new BigUint64Array([v]); }); }).join();`,
  "a write converts before it looks at the index": `var a = new BigInt64Array(1);
    a[4] = B(1); a["-0"] = B(2); a[0] = "5";
    var out = text(a) + String(a[4]) + thrown(function () { a[0] = 5; }) + thrown(function () { a[9] = 1; })
      + thrown(function () { a[0] = undefined; }) + Reflect.set(a, "0", B(4)) + text(a);`,
  "the content types do not mix": `var out = [
      function () { new BigInt64Array(new Int8Array(1)); }, function () { new Int8Array(new BigUint64Array(1)); },
      function () { new BigInt64Array(1).set(new Int8Array(1)); }, function () { new Int8Array(1).set(new BigInt64Array(1)); },
      function () { new BigInt64Array(1).set(new Int8Array(0)); }, function () { new BigInt64Array(1).set([1]); },
      function () { new BigInt64Array(1).set(new BigInt64Array(2)); },
      function () { new BigInt64Array(1).fill(1); }, function () { new BigInt64Array(1).fill(); },
      function () { new BigInt64Array(1).map(function () { return 1; }); }, function () { BigInt64Array.of(5); },
      function () { BigInt64Array(1); },
      function () { var a = new BigInt64Array(1); a.constructor = {}; a.constructor[Symbol.species] = Int8Array; a.slice(); },
    ].map(thrown).join();`,
  "the two BigInt arrays convert into each other": `var a = new BigInt64Array(3);
    a.set(new BigUint64Array([B(-5)]), 2); a.set([B(1)], 0);
    var out = text(new BigUint64Array(new BigInt64Array([B(-1), B(2)]))) + "|" + text(a) + "|" + text(BigUint64Array.from(a));`,
  "%TypedArray%'s methods": `var a = new BigInt64Array([B(3), B(1), B(2)]);
    var out = [text(a.slice(1)), text(a.subarray(1, 2)), text(new BigInt64Array(3).fill(B(7), 1)),
      text(a.map(function (x) { return x === B(1) ? B(20) : x; })), text(a.filter(function (x) { return x !== B(1); })),
      a.indexOf(B(1)), a.indexOf(1), a.includes(B(2)), String(a.at(-1)), a.join("-"), String(a),
      text(a.sort(function (x, y) { return Number(String(x)) - Number(String(y)); })), text(a.reverse()),
      text(a.copyWithin(0, 2)), new Int8Array([3, 1, 2]).sort().join()].join(";");
    for (var x of new BigUint64Array([B(-1)])) out += typeof x + String(x);`,
  "the constructors and prototypes, as a primordials file reads them": `var P = Object.getPrototypeOf(BigInt64Array.prototype);
    var held = {};
    function copy(source, prefix) {
      for (var key of Reflect.ownKeys(source))
        held[prefix + key] = Reflect.getOwnPropertyDescriptor(source, key).value;
    }
    function uncurry(f) { return function (self, ...args) { return Reflect.apply(f, self, args); }; }
    [BigInt64Array, BigUint64Array].forEach(function (c) { copy(c, c.name); copy(c.prototype, c.name + "Prototype"); });
    var fill = uncurry(P.fill), length = uncurry(Object.getOwnPropertyDescriptor(P, "length").get);
    var a = fill(new held.BigUint64ArrayPrototypeconstructor(2), B(-1));
    var out = Object.keys(held).join() + text(a) + length(a) + (P === Object.getPrototypeOf(Int8Array.prototype))
      + Object.prototype.toString.call(a) + held.BigInt64ArrayBYTES_PER_ELEMENT + BigInt64Array.length;`,
  "a constructor held as a value": `var out = [BigInt64Array, Int8Array, BigUint64Array].map(function (C) {
      var a = new C(2); return a.constructor.name + a.length + a.byteLength + typeof a[0];
    }).join() + typeof BigInt64Array;`,
};

it.each(Object.entries(CASES))("%s", (_name, source) => agrees(PRELUDE + source), SLOW);

it(
  "sort of BigInts without a comparator is refused by name at run time",
  async () => {
    const frame = await abortsAtRunTime(
      `${PRELUDE} var out = text(new BigInt64Array([B(2), B(1)]).sort());`,
      runnerOptions(),
      undefined,
      nodeOut,
    );
    expect(frame).toContain("__js_value_unsupported_at");
  },
  SLOW,
);
