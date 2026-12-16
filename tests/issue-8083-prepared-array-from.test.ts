// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8083 — on the Prepared path Array.from and Array.of are function values of the realm: Array.from iterates an object
// with the default array or TypedArray iterator (its length read on every step), reads an object without @@iterator
// as an array-like, maps through `mapfn` with `thisArg`, and constructs its result from a constructor `this`
// (an Array otherwise); Array.of likewise. Any other iterable is the run-time abort by name, which also fixes the
// TypedArray constructor's reading of a Set as an empty array-like. Each compile takes seconds, so sub-checks are
// batched.
import { runInNewContext } from "node:vm";
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "Array.from over Arrays, array-likes and TypedArrays, with and without a mapper",
  async () =>
    agrees(`var o = {};
var a = Array.from([1, , 3]);
var b = Array.from({ length: 3, 0: "x", 2: "z" }, function (v, i) { return v + i + (this === o); }, o);
var c = Array.from({ length: 2 }, function () { return "0"; });
var arr = [1, 2];
var grown = Array.from(arr, function (v) { if (arr.length < 4) arr.push(v * 10); return v; });
var like = { length: 2, 0: 1, 1: 2 };
var fixed = Array.from(like, function (v) { like.length = 5; return v; });
var t = Array.from(new Int16Array([3, 4]), function (v, i) { return v * 2 + i; });
var f = function (x, y) {}; f[0] = "f";
var out = a.length + a.join() + (1 in a) + "|" + b.join() + "|" + c.join() + "|" + grown.join() + "|" + fixed.length +
  "|" + t.join() + Array.isArray(t) + "|" + Array.from(f).join() + "|" + Array.from({}).length +
  Array.from.length + Array.from.name + Array.of.length + Array.of.name;`),
  SLOW,
);

it(
  "the TypeErrors: a mapper that is not callable, and items that are undefined or null",
  async () =>
    agrees(`function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor === TypeError ? "T" : "?"; } }
var read = 0; var items = { get length() { read++; return 0; } };
var out = t(function () { Array.from(); }) + t(function () { Array.from(null); }) + t(function () { Array.from(undefined); }) +
  t(function () { Array.from(items, 5); }) + t(function () { Array.from(items, {}); }) + read +
  t(function () { Array.from(items, undefined); }) + read;`),
  SLOW,
);

it(
  "a constructor this is constructed, any other this makes an Array; Array.of",
  async () =>
    agrees(`function C(n) { this.args = arguments.length + ":" + n; }
function K() {} var KB = K.bind(null);
var arrow = () => 0;
function N() { Object.preventExtensions(this); }
var r1 = Array.from.call(C, { length: 2, 0: "a", 1: "b" });
var r2 = Array.from.call(C, ["x"]);
var r3 = Array.of.call(C, 1, 2, 3);
var r4 = Array.from.call({}, [1, 2]);
var from = Array.from; var of = Array.of;
var r5 = from([4, 5]); var r6 = of(6, 7);
var r7 = Array.from.call(KB, [1]);
var r8 = Array.of.call(arrow, 1);
var r9 = Array.of.call(Math.cos); var r10 = Array.from.call(Math.max.bind(null), [1]);
var thrown = "";
try { Array.from.call(N, [1]); } catch (e) { thrown += e.constructor === TypeError; }
try { Array.from([1], function () { throw new RangeError(); }); } catch (e) { thrown += e.constructor === RangeError; }
var out = r1.args + r1[0] + r1[1] + r1.length + (r1 instanceof C) + "|" + r2.args + r2[0] + r2.length + "|" + r3.args +
  r3.length + r3[2] + "|" + Array.isArray(r4) + r4.join() + "|" + r5.join() + r6.join() + "|" + (r7 instanceof K) +
  r7.length + "|" + Array.isArray(r8) + r8.length + "|" + Array.of().length + Array.of(undefined).length + "|" + Array.isArray(r9) + Array.isArray(r10) + r10.length + "|" + thrown;`),
  SLOW,
);

it(
  "an iterable the realm does not iterate is refused by name",
  async () => {
    await abortsAtRunTime(
      `function* g() { yield 1; } Array.from(g());`,
      runnerOptions(),
      "Array.from: an object whose @@iterator the realm does not know",
    );
    await abortsAtRunTime(
      `var o = {}; o[Symbol.iterator] = function () { return [][Symbol.iterator](); }; Array.from(o);`,
      runnerOptions(),
      "Array.from: an iterable object the realm does not iterate",
    );
    await abortsAtRunTime(
      `function T() { return new Proxy({}, {}); } Array.of.call(T, 1);`,
      runnerOptions(),
      "Array.from or Array.of constructing a Proxy",
    );
    await abortsAtRunTime(`Array.from("ab");`, runnerOptions(), "Array.from over a string");
    await abortsAtRunTime(
      `new Int8Array(new Set([1, 2]));`,
      runnerOptions(),
      "the realm does not hold %Set.prototype%[Symbol.iterator]",
    );
  },
  SLOW,
);

// IteratorClose on an abrupt mapper: a `return` the default array iterator inherits cannot be called without the
// iterator object, so it is refused by name; an array-like has no iterator to close. node runs each in a fresh realm:
// they write Object.prototype or %IteratorPrototype%.
const MAPPER_THROWS = "function () { throw new RangeError(); }";
const CLOSED = "Array.from closing an iterator whose `return` the program defined";

it(
  "rethrows an abrupt mapper's error where no `return` is inherited, and closes no array-like",
  async () =>
    agreesWithNode(
      `var log = "";
try { Array.from([1, 2], ${MAPPER_THROWS}); } catch (e) { log += e.constructor === RangeError; }
try { Array.from(new Int8Array([1]), ${MAPPER_THROWS}); } catch (e) { log += e.constructor === RangeError; }
Object.prototype["return"] = function () { log += "R"; return {}; };
try { Array.from({ length: 2, 0: 1 }, ${MAPPER_THROWS}); } catch (e) { log += e.constructor === RangeError; }
var out = log;`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);

it.each([
  ["Object.prototype, over an Array", 'Object.prototype["return"] = R;', "Array.from([1, 2], M);"],
  ["Object.prototype, over a TypedArray", 'Object.prototype["return"] = R;', "Array.from(new Int8Array([1, 2]), M);"],
  [
    "%IteratorPrototype%",
    'function* gen() {}\nObject.getPrototypeOf(Object.getPrototypeOf(gen.prototype))["return"] = R;',
    "Array.from([1, 2], M);",
  ],
  [
    "Object.prototype, by the mapper itself",
    "",
    'Array.from([1, 2], function () { Object.prototype["return"] = R; M(); });',
  ],
])(
  "refuses by name the inherited `return` on %s an abrupt mapper would call",
  async (_, setup, call) => {
    const source = `var R = function () { return {}; };\nvar M = ${MAPPER_THROWS};\n${setup}\ntry { ${call} } catch (e) {}`;
    await abortsAtRunTime(source, runnerOptions(), CLOSED, (program) => runInNewContext(program, {}));
  },
  SLOW,
);
