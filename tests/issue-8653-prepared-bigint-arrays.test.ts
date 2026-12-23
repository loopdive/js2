// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8653) Each program below holds many cases, as a compile costs seconds: `out` is the list of their answers, which
// node computes from the same source. One `new` per constructor and call shape (`I`, `U`, `N`), as each site writes the
// construction out.
import { expect, it } from "vitest";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  nodeOut,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const agrees = (source: string, withWrong = false) => agreesWithNode(source, withWrong, runnerOptions(), freshRealmOut);

const PRELUDE = `
  function B(value) { return BigInt(value); }
  function I(value) { return new BigInt64Array(value); }
  function U(value) { return new BigUint64Array(value); }
  function N(value) { return new Int8Array(value); }
  function text(array) { var s = ""; for (var i = 0; i < array.length; i++) s += (i ? "," : "") + String(array[i]); return s; }
  function thrown(f) { try { f(); return "none"; } catch (e) { return e.constructor.name; } }
  function put(array, key, value) { return thrown(function () { array[key] = value; }); }
`;

/** One program: `PRELUDE`, then each case, a function body, in its own function. */
const program = (cases: Readonly<Record<string, string>>): string =>
  `${PRELUDE} var out = [${Object.entries(cases)
    .map(([name, body]) => `${JSON.stringify(name)}, (function () { ${body} })()`)
    .join(",\n")}].join("; ");`;

it(
  "a program that starts with a BigInt array",
  async () => {
    await agrees(
      `var a = new BigUint64Array(2); a[1] = BigInt(-1); var out = String(a[0]) + String(a[1]) + a.length;
      try { a[0] = function () {}; } catch (e) { out += e.constructor.name; }`,
      true,
    );
    await agrees(`var a = new BigInt64Array(2); var out = typeof a[0] + String(a[1]);`);
  },
  SLOW,
);

it(
  "`from` a string, in a program that iterates no other",
  () => agrees(`var s = "12"; var out = BigInt64Array.from("123").join() + "|" + BigInt64Array.from(s).join();`),
  SLOW,
);

it(
  "a BigInt array on a resizable buffer (#8692), by index and by key",
  () =>
    agrees(
      program({
        "follows the buffer's length": `var b = new ArrayBuffer(16, { maxByteLength: 32 }), a = new BigInt64Array(b);
          var key = 1, seen = [];
          a[0] = B(-1); a[key] = B(2);
          [32, 12, 8, 0, 24].forEach(function (n) { b.resize(n); seen.push(a.length + ":" + text(a)); });
          return seen.join("|") + put(a, 0, 1) + put(a, key, 1) + put(a, 0, "6") + text(a);`,
        "a fixed window past the end": `var b = new ArrayBuffer(16, { maxByteLength: 32 }), a = new BigUint64Array(b, 8, 1);
          a[0] = B(-1); b.resize(8);
          var cut = a.length + String(a[0]) + put(a, 0, B(1));
          b.resize(16); return cut + text(a) + thrown(function () { a.set([1]); });`,
      }),
    ),
  SLOW,
);

const ELEMENTS = {
  "wraps modulo 2^64, read signed": `var a = I(8);
    ["18446744073709551615", "9223372036854775808", "-9223372036854775809", "-36893488147419103233",
     "-9223372036854775808", "-18446744073709551616", "9223372036854775807", "340282366920938463463374607431768211457"]
      .forEach(function (n, i) { a[i] = B(n); });
    return text(a);`,
  "wraps modulo 2^64, read unsigned": `var a = U(6);
    ["-1", "18446744073709551621", "9223372036854775808", "-9223372036854775809", "4294967296", "-18446744073709551617"]
      .forEach(function (n, i) { a[i] = B(n); });
    return text(a) + (a[0] === B("18446744073709551615")) + (a[4] === B("4294967296"));`,
  "bytes, little-endian, and views on one buffer": `var a = I(2); a[1] = B("-1311768467463790320");
    function view(offset) { return new BigInt64Array(a.buffer, offset); }
    return new Uint8Array(a.buffer).join() + "|" + text(new BigUint64Array(a.buffer, 8, 1)) + "|" +
      view(8).byteOffset + thrown(function () { view(4); });`,
  "ToBigInt of what is constructed": `return text(I([B(1), true, "7", " ", [3],
      { valueOf: function () { return B(9); } }, { toString: function () { return "12"; } }]))
      + [1, undefined, null, Symbol("s"), "x", { valueOf: function () { return 1; } }]
        .map(function (v) { return thrown(function () { U([v]); }); }).join();`,
  "ToNumber of a function beside it": `var f = function () {}; return String(Number(f)) + Math.max(f, 1) + N([f])[0];`,
  "a write converts before it looks at the index": `var a = I(1);
    a[4] = B(1); a["-0"] = B(2); a[0] = "5";
    return text(a) + String(a[4]) + put(a, 0, 5) + put(a, 9, 1) + put(a, 0, undefined) + Reflect.set(a, "0", B(4)) + text(a);`,
};

/** In a program of its own: beside `Reflect` or `delete`, or for a class, a function's text is the run-time abort. */
const FUNCTIONS = {
  "ToBigInt of a function": `var a = I(1);
    function own(valueOf) { var f = function () {}; f.valueOf = valueOf; return f; }
    return [function () {}, Math.max, own(function () { return NaN; }), own(function () { return "x"; }),
      own(function () { return B(8); })].map(function (f) { return put(a, 0, f); }).join()
      + thrown(function () { a.fill(function () {}); }) + thrown(function () { U([Math.max]); }) + text(a);`,
};

const CONTENT_TYPES = {
  "do not mix": `function set(array, source) { return function () { array.set(source); }; }
    return [
      function () { I(N(1)); }, function () { N(U(1)); },
      set(I(1), N(1)), set(N(1), I(1)), set(I(1), N(0)), set(I(1), [1]), set(I(1), I(2)),
      function () { I(1).fill(1); }, function () { I(1).fill(); },
      function () { I(1).map(function () { return 1; }); }, function () { BigInt64Array.of(5); },
      function () { BigInt64Array(1); },
      function () { var a = I(1); a.constructor = {}; a.constructor[Symbol.species] = Int8Array; a.slice(); },
    ].map(thrown).join();`,
  "the two BigInt arrays convert into each other": `var a = I(3);
    a.set(U([B(-5)]), 2); a.set([B(1)], 0);
    return text(U(I([B(-1), B(2)]))) + "|" + text(a) + "|" + text(BigUint64Array.from(a));`,
  "%TypedArray%'s methods": `var a = I([B(3), B(1), B(2)]), s = "";
    for (var x of U([B(-1)])) s += typeof x + String(x);
    return [text(a.slice(1)), text(a.subarray(1, 2)), text(I(3).fill(B(7), 1)),
      text(a.map(function (x) { return x === B(1) ? B(20) : x; })), text(a.filter(function (x) { return x !== B(1); })),
      a.indexOf(B(1)), a.indexOf(1), a.includes(B(2)), String(a.at(-1)), a.join("-"), String(a),
      text(a.sort(function (x, y) { return Number(String(x)) - Number(String(y)); })), text(a.reverse()),
      text(a.copyWithin(0, 2)), N([3, 1, 2]).sort().join(), s].join(";");`,
};

const CONSTRUCTORS = {
  "as a primordials file reads them": `var P = Object.getPrototypeOf(BigInt64Array.prototype);
    var held = {};
    function copy(source, prefix) {
      for (var key of Reflect.ownKeys(source))
        held[prefix + key] = Reflect.getOwnPropertyDescriptor(source, key).value;
    }
    function uncurry(f) { return function (self, ...args) { return Reflect.apply(f, self, args); }; }
    [BigInt64Array, BigUint64Array].forEach(function (c) { copy(c, c.name); copy(c.prototype, c.name + "Prototype"); });
    var fill = uncurry(P.fill), length = uncurry(Object.getOwnPropertyDescriptor(P, "length").get);
    var a = fill(new held.BigUint64ArrayPrototypeconstructor(2), B(-1));
    return Object.keys(held).join() + text(a) + length(a) + (P === Object.getPrototypeOf(Int8Array.prototype))
      + Object.prototype.toString.call(a) + held.BigInt64ArrayBYTES_PER_ELEMENT + BigInt64Array.length;`,
  "held as values": `return [BigInt64Array, Int8Array, BigUint64Array].map(function (C) {
      var a = new C(2); return a.constructor.name + a.length + a.byteLength + typeof a[0];
    }).join() + typeof BigInt64Array;`,
};

it.each(
  Object.entries({
    "an element": ELEMENTS,
    "a function": FUNCTIONS,
    "the content types": CONTENT_TYPES,
    "the constructors": CONSTRUCTORS,
  }),
)(
  "%s",
  async (_name, cases) => {
    // The compiler's checks of its own data, four fifths of these compiles, run on the small programs above.
    setPreparedValidation(false);
    try {
      await agrees(program(cases));
    } finally {
      setPreparedValidation(true);
    }
  },
  SLOW,
);

it.each([
  ["sort of BigInts without a comparator", "String(a.sort()[0])"],
  ["an Atomics function of a BigInt element", "String(Atomics.add(a, 0, BigInt(1)))"],
])(
  "%s is refused by name at run time",
  async (_name, answer) => {
    const frame = await abortsAtRunTime(
      `var a = new BigInt64Array(2); a[0] = BigInt(1); var out = ${answer}; function unused() {}`,
      runnerOptions(),
      undefined,
      nodeOut,
    );
    expect(frame).toContain("__js_value_unsupported_at");
  },
  SLOW,
);
