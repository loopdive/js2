// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7914 slice 1 — the Array.prototype algorithms a dynamic call reaches on the Prepared path: some, filter, map,
// reduce, reduceRight, lastIndexOf, slice, splice, toString and toLocaleString, and ArraySpeciesCreate for filter, map,
// concat, slice and splice. Each program computes `out` and is checked against node in a fresh realm, with a wrong
// answer that must throw (tests/helpers/prepared-node-agreement.ts). Every row runs both as a method call at its site
// and through the realm's built-in caller (`Array.prototype.m.call`), the two ways a call reaches an algorithm.
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const CALLS = "\nvar k = function(){ return 1; }; k();";
const agrees = (body: string) => agreesWithNode(body + CALLS, true, runnerOptions(), freshRealmOut);

/** A log of observable steps, a getter-counting array-like and a counting callback, shared by the rows. */
const LOG = `var log = [];
var note = function (s) { log.push(s); };
var arrayLike = function () {
  var o = { 0: "a", 2: "c" };
  Object.defineProperty(o, "length", { get: function () { note("len"); return 3; } });
  Object.defineProperty(o, "1", { get: function () { note("get1"); return "b"; }, configurable: true });
  return o;
};`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "some, filter, map: callback order, holes, array-like this, getters",
    `${LOG}
var a = [1, 2, 3, 4]; delete a[2];
var out = "";
out += a.some(function (x, i) { note("s" + i); return x > 3; }) + "|";
out += a.filter(function (x, i, o) { note("f" + i); return o === a && x !== 2; }).join() + "|";
out += a.map(function (x, i) { return x * 10 + i; }).join() + ":" + a.map(function (x) { return String(x); }).length + "|";
out += Array.prototype.filter.call(arrayLike(), function (x) { note("cb" + x); return x !== "b"; }).join() + "|";
out += Array.prototype.map.call(arrayLike(), function (x) { return x + x; }).join() + "|";
out += Array.prototype.some.call(arrayLike(), function (x) { return x === "z"; }) + "|";
out += [].some(function () { return true; }) + "|" + log.join();`,
  ],
  [
    "length shrunk mid-iteration, and an element deleted ahead of the index",
    `var a = [1, 2, 3, 4, 5];
var seen = [];
var kept = a.filter(function (x, i, o) { seen.push(x); if (i === 1) o.length = 3; return true; });
var b = [1, 2, 3, 4];
var mapped = b.map(function (x, i, o) { if (i === 0) delete o[2]; return x; });
var c = [5, 6, 7];
var reduced = c.reduceRight(function (p, x, i, o) { if (i === 2) o.length = 1; return p + x; });
var out = seen.join() + "|" + kept.join() + "|" + mapped.length + (2 in mapped) + "|" + reduced;`,
  ],
  [
    "a non-callable callback is the TypeError after the length is read, for each method",
    `var n = 0;
var o = { get length() { n++; return 2; }, 0: 1, 1: 2 };
var out = "";
var methods = ["some", "filter", "map", "reduce", "reduceRight"];
for (var i = 0; i < methods.length; i++) {
  try { Array.prototype[methods[i]].call(o, {}); out += "none"; } catch (e) { out += e instanceof TypeError; }
}
try { [1].filter(); } catch (e) { out += e.constructor === TypeError; }
out += n;`,
  ],
  [
    "reduce and reduceRight: with and without an initial value, holes, the empty TypeError",
    `var a = [1, 2, 3, 4]; delete a[0];
var out = "";
out += a.reduce(function (p, x, i) { return p + "," + x + "@" + i; }) + "|";
out += a.reduce(function (p, x) { return p + x; }, 100) + "|";
out += a.reduceRight(function (p, x, i) { return p + "," + x + "@" + i; }) + "|";
out += a.reduceRight(function (p, x) { return p + x; }, "r") + "|";
out += [].reduce(function () {}, "init") + "|" + [7].reduce(function () { return "never"; }) + "|";
out += [].reduce(function () {}, undefined) + "|";
try { [].reduce(function () {}); } catch (e) { out += e instanceof TypeError; }
var holes = [1, 2]; delete holes[0]; delete holes[1];
try { holes.reduceRight(function () {}); } catch (e) { out += e instanceof TypeError; }
out += "|" + Array.prototype.reduce.call({ length: 2, 0: "x", 1: "y" }, function (p, x) { return p + x; });`,
  ],
  [
    "lastIndexOf: fromIndex absent, -0, negative, at least the length, -Infinity, undefined, NaN",
    `var a = [1, 2, 3, 2, 1];
var out = [a.lastIndexOf(2), a.lastIndexOf(1, -0), a.lastIndexOf(1, -1), a.lastIndexOf(2, -3), a.lastIndexOf(1, -5),
  a.lastIndexOf(1, -6), a.lastIndexOf(2, 2.9), a.lastIndexOf(1, 5), a.lastIndexOf(1, 99), a.lastIndexOf(1, -Infinity),
  a.lastIndexOf(1, Infinity), a.lastIndexOf(1, undefined), a.lastIndexOf(1, NaN), a.lastIndexOf(9),
  Array.prototype.lastIndexOf.call({ length: 3, 1: NaN, 2: "x" }, "x"), [, 1].lastIndexOf(undefined)].join();`,
  ],
  [
    "indexOf and lastIndexOf on an empty array-like never convert fromIndex",
    `var calls = 0;
var counting = { valueOf: function () { calls++; return 0; } };
var throwing = { valueOf: function () { throw new Error("converted"); } };
var empty = { length: 0 };
var out = [Array.prototype.indexOf.call(empty, 1, counting), Array.prototype.lastIndexOf.call(empty, 1, counting),
  Array.prototype.indexOf.call(empty, 1, throwing), Array.prototype.lastIndexOf.call(empty, 1, throwing),
  [].indexOf(1, throwing), [].lastIndexOf(1, throwing), calls].join();
out += "|" + [1, 2].lastIndexOf(1, counting) + calls;`,
  ],
  [
    "slice: relative start and end, an undefined end, holes, an array-like this",
    `var a = [1, 2, 3, 4, 5]; delete a[3];
var out = [a.slice(1).join(), a.slice(-2).join(), a.slice(1, -1).join(), a.slice().length, a.slice(2, undefined).join(),
  a.slice(undefined, 2).join(), a.slice(4, 1).length, a.slice(-Infinity, Infinity).length, a.slice(1.7, 3.2).join(),
  a.slice(1, 4).length, String(3 in a.slice(0))].join("|");
out += "|" + Array.prototype.slice.call({ length: 3, 1: "m" }, 0).join("-");`,
  ],
  [
    "splice: deleteCount absent and given, items more and fewer, holes moved, an array-like this",
    `var out = "";
var show = function (r, a) { out += r.join() + ":" + a.join() + ":" + a.length + "|"; };
var a = [1, 2, 3, 4, 5], r = a.splice(1, 2); show(r, a);
a = [1, 2, 3, 4, 5]; r = a.splice(1, 1, "x", "y", "z"); show(r, a);
a = [1, 2, 3]; r = a.splice(1); show(r, a);
a = [1, 2, 3]; r = a.splice(); show(r, a);
a = [1, 2, 3]; r = a.splice(-2, -1); show(r, a);
a = [1, 2, 3]; r = a.splice(0, undefined, "u"); show(r, a);
a = [1, 2, 3, 4]; delete a[1]; r = a.splice(0, 1, "a", "b"); show(r, a); out += (1 in a) + "" + (2 in a) + "|";
a = [1, 2, 3, 4]; delete a[3]; r = a.splice(0, 2, "a"); show(r, a); out += (2 in a) + "|";
var o = { length: 4, 0: "p", 1: "q", 3: "s" };
r = Array.prototype.splice.call(o, 1, 2, "n");
out += r.join() + ":" + o.length + o[0] + o[1] + o[2] + (3 in o);`,
  ],
  [
    "toString calls the join the array holds, else the tag; toLocaleString calls each element's",
    `var n = 0;
var element = { toLocaleString: function () { n++; return "L" + n; } };
var own = [1, 2]; own.join = function () { return "own:" + this.length; };
var none = [1]; none.join = 5;
var out = [[1, 2, 3].toString(), [].toString(), own.toString(), none.toString(),
  Array.prototype.toString.call({ join: function () { return "J"; } }), Array.prototype.toString.call({}),
  Array.prototype.toString.call(new String("ab")),
  [undefined, element, null, element].toLocaleString(), [].toLocaleString(), n].join("|");
try { Array.prototype.toString.call(undefined); } catch (e) { out += e instanceof TypeError; }`,
  ],
];

describe("#7914 — Array.prototype algorithms agree with node", () => {
  it.each(ROWS)("%s", async (_label, body) => agrees(body), SLOW);
});

/**
 * ArraySpeciesCreate (§10.4.2.3) for filter, map, concat, slice and splice. In the symbol-free realm every result is a
 * realm Array: `this` no Array, `constructor` undefined, %Array%, or an object or function without @@species. A
 * primitive `constructor` is the TypeError, and the `constructor` getter runs once per call.
 */
const SPECIES = `var out = "";
var calls = {
  filter: function (a) { return a.filter(function () { return true; }); },
  map: function (a) { return a.map(function (x) { return x; }); },
  concat: function (a) { return a.concat([9]); },
  slice: function (a) { return a.slice(0); },
  splice: function (a) { return a.splice(0, 1); },
};
var names = ["filter", "map", "concat", "slice", "splice"];`;

describe("#7914 — ArraySpeciesCreate", () => {
  it(
    "a plain array, an array-like this, an undefined, %Array% and a function constructor give a realm Array",
    () =>
      agrees(`${SPECIES}
for (var i = 0; i < names.length; i++) {
  var f = calls[names[i]];
  var plain = f([1, 2]);
  var like = Array.prototype[names[i]].call({ length: 1, 0: 1, constructor: 7 }, function () { return 1; }, 0);
  var undef = [1, 2]; undef.constructor = undefined;
  var same = [1, 2]; same.constructor = Array;
  var patched = [1, 2]; patched.constructor = function () {};
  var object = [1, 2]; object.constructor = {};
  out += [plain, like, f(undef), f(same), f(patched), f(object)].map(function (r) {
    return Array.isArray(r) && r instanceof Array ? "A" : "x";
  }).join("") + ",";
}`),
    SLOW,
  );
  it(
    "the constructor getter runs once per call; a primitive constructor is the TypeError",
    () =>
      agrees(`${SPECIES}
for (var i = 0; i < names.length; i++) {
  var gets = 0;
  var a = [1, 2];
  Object.defineProperty(a, "constructor", { get: function () { gets++; return undefined; } });
  calls[names[i]](a);
  var b = [1, 2]; b.constructor = 0;
  try { calls[names[i]](b); out += "none"; } catch (e) { out += e instanceof TypeError; }
  out += gets + ",";
}`),
    SLOW,
  );
  it(
    "an Array subclass instance is refused at its class definition",
    async () => {
      expect(
        await refusal(
          "class S extends Array {}\nvar out = String(new S().filter(function () { return true; }).length);" + CALLS,
          runnerOptions(),
        ),
      ).toContain("evaluates its extends clause at its definition");
    },
    SLOW,
  );
});

// What slice 1 leaves out is a named run-time abort, never a wrong answer: a primitive element's toLocaleString is its
// prototype's built-in (slices 2 and 4), and the realm lacks a String object's own index properties.
describe("#7914 — what slice 1 leaves out aborts by name", () => {
  it.each([
    [
      "toLocaleString of a primitive element",
      "var out = [1].toLocaleString();",
      "Array.prototype.toLocaleString of a primitive element",
    ],
    [
      "slice of a String object",
      'var out = Array.prototype.slice.call(new String("ab"), 0).join();',
      "an own-property operation on a String object with a key that may be an index",
    ],
    [
      "toString of a String object holding the realm's join (join's own String-object guard)",
      'var s = new String("ab"); s.join = Array.prototype.join;\nvar out = Array.prototype.toString.call(s);',
      "an own-property operation on a String object with a key that may be an index",
    ],
    [
      "a built-in constructor other than %Array%, which may hold a @@species (%RegExp%'s)",
      "var a = [1, 2]; a.constructor = RegExp;\nvar out = String(a.map(function (x) { return x; }).length);",
      "ArraySpeciesCreate with a built-in constructor other than %Array%",
    ],
  ])("%s", async (_label, body, reason) => abortsAtRunTime(body + CALLS, runnerOptions(), reason, freshRealmOut), SLOW);
});
