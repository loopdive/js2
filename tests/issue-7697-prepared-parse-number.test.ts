// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7697) The Prepared path's direct `parseInt` / `parseFloat` calls, served by the realm, and its BigInt guard. The
// operands are function parameters, so nothing folds at compile time.
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, refusal, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SHOW = `function show(v) { return v === 0 && 1 / v < 0 ? "-0" : String(v); }
var out = "";
function add(v) { out = out + show(v) + ","; }`;

describe("#7697 parseInt / parseFloat on the Prepared path", () => {
  it("parseInt: radix forms and input shapes agree with node", async () => {
    await agreesWithNode(`${SHOW}
function pi(s, r) { return parseInt(s, r); }
function pi1(s) { return parseInt(s); }
add(pi1("0x1f")); add(pi("0x1f", undefined)); add(pi("0x1f", 0)); add(pi("17", 8)); add(pi("ff", 16));
add(pi("0xff", 16)); add(pi("0xff", 8)); add(pi("101", 2)); add(pi("zz", 36)); add(pi("1", 37)); add(pi("1", 1));
add(pi("ff", 4294967312)); add(pi("12", -4294967286)); add(pi("12", "8")); add(pi("12", 8.9));
add(pi1(" -12px")); add(pi1("")); add(pi1("+7")); add(pi1("0x")); add(pi1("-0")); add(pi1(42.9)); add(pi1(null));
add(pi(null, 36)); add(pi1(undefined)); add(pi1(true)); add(pi1({ toString: function () { return "33"; } }));
add(parseInt());`);
  }, 120_000);

  it("parseInt: white space, the 0X prefix and radix conversions agree with node", async () => {
    await agreesWithNode(`${SHOW}
function pi(s, r) { return parseInt(s, r); }
add(pi("\\u00A0\\uFEFF\\u2028 12", 10)); add(pi("\\u180E12", 10)); add(pi("0X1F")); add(pi("-0X1f", 16));
add(pi("12", NaN)); add(pi("12", Infinity)); add(pi("12", -Infinity)); add(pi("12", -8)); add(pi("12", 36.9));
add(pi("11", { valueOf: function () { return 2; } })); add(pi("11", null)); add(pi("11", true));
add(pi("9007199254740993")); add(pi("18446744073709551616"));`);
  }, 120_000);

  it("keeps a program's own parseInt, and refuses the call forms without a plan by name", async () => {
    await agreesWithNode(`function own(s) { var parseInt = function (v) { return "mine:" + v; }; return parseInt(s); }
function param(parseFloat, s) { return parseFloat(s); }
var out = own("7") + ":" + param(function (v) { return "p:" + v; }, "8");`);
    expect(
      await abortBodies(
        `function spread(a) { return parseInt(...a); }\nfunction value() { return parseInt; }\nvar out = "x";`,
      ),
    ).toEqual(
      expect.arrayContaining([
        'spread: ir/from-ast: direct call to "parseInt" has no exact AST-site plan in spread',
        'value: ir/from-ast: identifier "parseInt" is not in scope in value',
      ]),
    );
  }, 120_000);

  // Known limits of the shared native bodies (parse-number-bodies.ts, also the ordinary standalone pipeline's), not
  // asserted here: parseInt accumulates in f64, so a decimal string of 19 or more digits can be off by one ulp
  // ("9223372036854775807"); parseFloat("2.5e-324") is 0 where node says 5e-324.

  it("parseFloat: decimal literal prefixes agree with node", async () => {
    await agreesWithNode(`${SHOW}
function pf(v) { return parseFloat(v); }
add(pf("1e3")); add(pf(".5")); add(pf("Infinity")); add(pf("-Infinity")); add(pf("  3.14abc")); add(pf(""));
add(pf("1e")); add(pf("0x10")); add(pf(2.5)); add(pf("-0")); add(pf("1.7976931348623157e308")); add(pf("5e-324"));
add(pf(null)); add(pf({ toString: function () { return "7.25x"; } })); add(parseFloat());`);
  }, 120_000);

  it("evaluates every argument in order, then ToString, then the radix's ToNumber", async () => {
    await agreesWithNode(`var log = "";
function arg(v, tag) { log = log + tag; return v; }
function call(a, b, c) { return parseInt(arg(a, "1"), arg(b, "2"), arg(c, "3")); }
function pf(a, b) { return parseFloat(arg(a, "f"), arg(b, "g")); }
var s = { toString: function () { log = log + "s"; return "11"; } };
var r = { valueOf: function () { log = log + "r"; return 2; } };
var out = call(s, r, 0) + ":" + log + ":" + pf("2.5", 1) + ":" + log;`);
  }, 120_000);

  it("serves acorn's shapes, and a top-level call", async () => {
    await agreesWithNode(`function readInt(str) { return parseInt(str, 8); }
function readRadixNumber(str, radix) { var val = parseInt(str, radix); return val; }
function readNumber(str) { return parseFloat(str); }
var out = readInt("17") + ":" + readRadixNumber("1f", 16) + ":" + readNumber("1.5e2") + ":" + parseInt("17", 8);`);
  }, 120_000);
});

describe("#7697 BigInt is absent on the Prepared path", () => {
  // A deliberate divergence from node (which has BigInt): the IR has no BigInt value, so this path's realm has no
  // `BigInt` global, as a pre-ES2020 engine. `typeof BigInt` is "undefined", acorn's guard takes its null arm, and
  // any other read or call throws `ReferenceError: BigInt is not defined`.
  it('answers typeof BigInt with "undefined" and folds the guard to null', async () => {
    const source = `function g(str) { return typeof BigInt !== "undefined" ? BigInt(str) : null; }
var out = typeof BigInt + ":" + g("12");
if (out !== "undefined:null") throw 1;`;
    expect(await runPrepared(source)).toBe("returned");
    expect(await runPrepared(source.replace('"undefined:null"', '"function:12"'))).toBe("threw");
  }, 120_000);

  it("throws a ReferenceError for a call or read of BigInt, and serves the if / && guards", async () => {
    const source = `function h(s) { return BigInt(s); }
function r() { var b = BigInt; return typeof b; }
function g(s) { if (typeof BigInt !== "undefined") return BigInt(s); return null; }
function k(s) { return typeof BigInt === "function" && BigInt(s); }
function caught(f) { try { f("1"); return "none"; } catch (e) { return (e instanceof ReferenceError) + ":" + e.message; } }
var out = caught(h) + "," + caught(r) + "," + g("1") + "," + k("1");
if (out !== "true:BigInt is not defined,true:BigInt is not defined,null,false") throw 1;`;
    expect(await abortBodies(source)).toEqual([]);
    expect(await runPrepared(source)).toBe("returned");
    expect(await runPrepared(source.replace("null,false", "1,1"))).toBe("threw");
  }, 120_000);

  // The global object inherits Object.prototype, so a program that may install the key there keeps main's refusal:
  // "undefined" would be wrong on any engine.
  it.each([
    ["a store on Object.prototype", `Object.prototype.BigInt = 5;`],
    ["a store through an alias", `var o = Object.prototype; o.BigInt = 1;`],
    ["defineProperty", `Object.defineProperty(Object.prototype, "BigInt", { value: 1 });`],
  ])(
    "keeps the refusal after %s",
    async (_label, write) => {
      expect(await refusal(`${write}\nvar out = typeof BigInt;`)).toContain('identifier "BigInt" is not in scope');
    },
    120_000,
  );

  // A script's own top-level `BigInt` (`var` or `function`) refuses as before #7697: only a nested declaration runs.
  it("leaves a program's own BigInt untouched", async () => {
    await agreesWithNode(`function k(s) {
  function BigInt(v) { return "mine:" + v; }
  return typeof BigInt + ":" + BigInt(s);
}
var out = k("1");`);
    // A script's top-level BigInt keeps the refusal it had before #7697 (it merges with the lib's declaration).
    expect(
      await abortBodies(
        `function BigInt(v) { return "mine:" + v; }\nfunction k(s) { return typeof BigInt + ":" + BigInt(s); }\nvar out = k("1");`,
        runnerOptions(),
      ),
    ).toEqual(['k: ir/from-ast: identifier "BigInt" is not in scope in k']);
  }, 120_000);
});
