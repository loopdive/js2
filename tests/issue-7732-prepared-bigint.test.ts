// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7732) The Prepared path's bigint kind and the realm's `BigInt` global: acorn's shapes, exactness past 2^64, strict
// equality, ToBoolean, the errors, and the named run-time aborts of the operations not implemented (#7526). Every
// BigInt is made at run time from a function parameter, so nothing folds and no operand is checker-typed `bigint`.
import { afterEach, describe, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const WIDE = "0x" + "f".repeat(40);

describe("#7732 BigInt on the Prepared path", () => {
  it("serves acorn's stringToBigInt, its literal's bigint field and its key's String", async () => {
    await agreesWithNode(`function stringToBigInt(str) {
  if (typeof BigInt !== "function") return null;
  return BigInt(str);
}
function field(value, raw) { return value != null ? value.toString() : raw; }
var big = stringToBigInt("123456789012345678901234567890");
var out = typeof BigInt + ":" + typeof big + ":" + [
  field(stringToBigInt("123"), "x"), field(stringToBigInt("0xff"), "x"), field(stringToBigInt("0o17"), "x"),
  field(stringToBigInt("0b11"), "x"), field(big, "x"), field(null, "raw"), String(stringToBigInt("0xff")), String(big)
].join(",");`);
  }, 120_000);

  it("compiles the integration lane's repros, whose computed-key writes defeated the absence guard", async () => {
    const s2b = `function s2b(str) { if (typeof BigInt !== "function") { return null } return BigInt(str) }`;
    await agreesWithNode(`${s2b}\nvar out = String(s2b("12"));`);
    await agreesWithNode(`${s2b}\nvar keywords = {}; function kw(name) { keywords[name] = 1 } kw("x");
var out = String(s2b("12"));`);
    await agreesWithNode(`${s2b}\nvar o = {}; var k = "a"; o[k] = 1;\nvar out = String(s2b("0xff"));`);
  }, 120_000);

  it("is exact past 2^64 in parse and format", async () => {
    await agreesWithNode(`function s(str) { return BigInt(str); }
var w = s("${WIDE}");
var out = [w.toString(), w.toString(16), w.toString(2), w.toString(36), s("255").toString(2), String(s("-123")),
  String(s(" 12 ")), String(s("-9223372036854775808")), String(s("9223372036854775808")),
  String(s("-18446744073709551616")), String(s("1").valueOf()), s("2").toString(undefined)].join(",");`);
  }, 120_000);

  it("compares separately made BigInts by value, and tests ToBoolean exactly", async () => {
    await agreesWithNode(`function s(str) { return BigInt(str); }
function eq(a, b) { return a == b; }
var out = [s("255") === s("0xff"), s("255") !== s("255"), s("255") === "255", s("255") === 255,
  s("${WIDE}") === s("${WIDE}"), eq(s("7"), s("0x7")), eq(s("7"), null), !!s("0"), !!s("18446744073709551616"),
  !!s("-1"), Object.prototype.toString.call(s("1"))].join(",");`);
  }, 120_000);

  // (#8378) `+b` was a named abort until ToNumber of a BigInt threw its TypeError.
  it("throws the TypeError for ToNumber of a BigInt an untyped operand holds", async () => {
    await agreesWithNode(`function op(a) { return +a; }
var out;
try { out = String(op(BigInt("1"))); } catch (e) { out = e.name; }`);
  }, 120_000);

  // (#8349) These were named aborts until BigInt arithmetic and ordering existed.
  it("adds, orders and loosely equates BigInts that untyped operands hold", async () => {
    await agreesWithNode(`function nameOf(f) { try { f(); return "none"; } catch (e) { return e.name; } }
function add(a, b) { return a + b; }
function lt(a, b) { return a < b; }
function eq(a, b) { return a == b; }
var out = [String(add(BigInt("1"), BigInt("2"))), nameOf(function () { return add(BigInt("1"), 1); }),
  lt(BigInt("1"), BigInt("2")), lt(BigInt("2"), 1.5), eq(BigInt("1"), 1),
  eq({ valueOf: function () { return BigInt("5"); } }, 5)].join(",");`);
  }, 120_000);

  it("throws the SyntaxError, RangeError and TypeError node throws", async () => {
    await agreesWithNode(`function nameOf(f) { try { f(); return "none"; } catch (e) { return e.name; } }
function s(v) { return BigInt(v); }
var out = [nameOf(function () { return s("12abc"); }), nameOf(function () { return s(1.5); }),
  nameOf(function () { return s(undefined); }), nameOf(function () { return new BigInt(1); }),
  nameOf(function () { return s("1").toString(1); }), String(s(5)), String(s(true)), String(s(-7)),
  String(s(-9223372036854775808))].join(",");`);
  }, 120_000);

  it("serves BigInt through a value, and BigInt.prototype's tag", async () => {
    await agreesWithNode(`function id(x) { return x; }
function nameOf(f) { try { f(); return "none"; } catch (e) { return e.name; } }
var f = id(BigInt);
var out = [String(f(id("9"))), nameOf(function () { return new f(1); }),
  Object.prototype.toString.call(BigInt.prototype), Object.prototype.toString.call(id(BigInt.prototype)),
  typeof BigInt.prototype.toString].join(",");`);
  }, 120_000);

  it("answers a BigInt's own-property queries, and a conversion method that returns a BigInt", async () => {
    await agreesWithNode(`function id(x) { return x; }
var b = BigInt(id("1"));
var o = { valueOf: function () { return BigInt("5"); } };
var t = { toString: function () { return BigInt("6"); } };
var out = [id(b).hasOwnProperty("x"), Object.prototype.propertyIsEnumerable.call(id(b), "y"),
  Object.hasOwn(id(b), "toString"), String(id(t)), "" + id(t), id(o) == id(BigInt("5")), id(o) + "x"].join(",");`);
  }, 120_000);

  // (#7739) The realm's descriptor conversion calls the dynamic value's one ToBoolean, which reads a BigInt, narrow
  // or wide, by its value.
  it("reads a BigInt descriptor attribute through the one ToBoolean", async () => {
    await agreesWithNode(
      `var o = {};
Object.defineProperty(o, "a", { enumerable: BigInt("1"), value: 1 });
Object.defineProperty(o, "b", { enumerable: BigInt("0"), value: 2 });
Object.defineProperty(o, "c", { enumerable: BigInt("18446744073709551616"), value: 3 });
var out = Object.keys(o).join(",");`,
      true,
      runnerOptions(),
    );
  }, 120_000);

  it("reads a key BigInt.prototype owns, where the program holds it", async () => {
    await agreesWithNode(
      `var P = BigInt.prototype;\nfunction r(v) { return v.toLocaleString; }\nvar out = typeof r(BigInt("1"));`,
      true,
      runnerOptions(),
    );
  }, 120_000);

  it.each([
    [
      "a key BigInt.prototype owns, read where the program does not hold it",
      `function r(v) { return v.toLocaleString; }\nout = typeof r(BigInt("1"));`,
      "member read 'toLocaleString' of a bigint needs BigInt.prototype's properties",
    ],
  ])(
    "aborts by name at %s",
    async (_label, source, reason) => {
      // node throws a TypeError for `+b`, which the program catches; the abort is uncatchable.
      await abortsAtRunTime(
        `function run() {\nvar out;\ntry {\n${source}\n} catch (e) { out = e.name; }\nreturn out;\n}\nvar out = run();`,
        runnerOptions(),
        reason,
      );
    },
    120_000,
  );
});
