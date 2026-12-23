// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8400) The Prepared path's direct `escape` / `unescape` calls (Annex B §B.2.1), served by the realm with the bodies
// the legacy standalone natives share. The operands are function parameters, so nothing folds at compile time.
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const ADD = `var out = "";
function add(v) { out = out + v + ","; }`;

describe("#8400 escape / unescape on the Prepared path", () => {
  it("escape: the rows of test262's argument_types.js and other non-string operands agree with node", async () => {
    await agreesWithNode(`${ADD}
function esc(v) { return escape(v); }
add(esc(null)); add(esc(undefined)); add(escape()); add(esc(true)); add(esc(false)); add(esc(-0)); add(esc(0));
add(esc(1)); add(esc(NaN)); add(esc(Number.POSITIVE_INFINITY)); add(esc(Number.NEGATIVE_INFINITY)); add(esc(1.5e21));
add(esc(-7.25)); add(esc({ toString: function () { return "a b"; } })); add(esc([1, "x y"])); add(esc(""));`);
  }, 120_000);

  it("escape: the unreserved set, %XX below 256 and %uXXXX from 256 agree with node", async () => {
    await agreesWithNode(`${ADD}
function esc(v) { return escape(v); }
add(esc("azAZ09@*_+-./")); add(esc(" ~,;=?&#")); add(esc("\\x00\\x01\\x7f\\x80\\xff")); add(esc("\\u0100\\u0101\\u0fff"));
add(esc("\\ufffd\\ufffe\\uffff")); add(esc("\\ud834\\udf06")); add(esc("%u0041%41")); add(esc("caf\\u00e9 \\u20ac"));`);
  }, 120_000);

  it("unescape: %XX, %uXXXX, either hex case, the malformed forms and the argument types agree with node", async () => {
    await agreesWithNode(`${ADD}
function un(v) { return unescape(v); }
add(un("%41%62%63")); add(un("%u0041%u00e9%uFFFF%u20AC")); add(un("%a1%A1%fF")); add(un("%u004")); add(un("%u004G"));
add(un("%u00G1")); add(un("%4")); add(un("%zz")); add(un("%")); add(un("%%41")); add(un("%u")); add(un("%U0041"));
add(un("abc")); add(un("")); add(un("%41%")); add(un("%u0041%4")); add(un("%uD834%uDF06"));
add(un(null)); add(un(undefined)); add(unescape()); add(un(true)); add(un(false)); add(un(-0)); add(un(0)); add(un(1));
add(un(NaN)); add(un(Number.POSITIVE_INFINITY)); add(un(Number.NEGATIVE_INFINITY));
add(un({ toString: function () { return "%41%u0042"; } }));`);
  }, 120_000);

  it("round-trips, evaluates every argument in order, then converts the first", async () => {
    await agreesWithNode(`var log = "";
function arg(v, tag) { log = log + tag; return v; }
function call(a, b) { return escape(arg(a, "1"), arg(b, "2")); }
function back(a, b) { return unescape(arg(a, "3"), arg(b, "4")); }
var s = { toString: function () { log = log + "s"; return "a b"; } };
var t = { toString: function () { log = log + "t"; return "%u0100"; } };
var out = call(s, 0) + ":" + back(t, 0) + ":" + log + ":" + unescape(escape("\\u0100 ~%")) + ":" + escape(unescape("%u0100%20%7E"));`);
  }, 120_000);

  it("JSON.parse's \\uXXXX digits, which share unescape's classifier, agree with node", async () => {
    await agreesWithNode(`var out = "", parse = JSON.parse, slash = String.fromCharCode(92);
function add(digits) {
  try { out = out + parse('"' + slash + "u" + digits + '"') + ","; }
  catch (e) { out = out + (e instanceof SyntaxError) + ","; }
}
add("0041"); add("00e9"); add("00E9"); add("fFaA"); add("d834"); add("20AC!"); add("005"); add("0X50"); add("00G0");
add("000g"); add("/000"); add(":000"); add("@000"); add("\`000"); add("\\u0130041");`);
  }, 120_000);

  it("keeps a program's own escape, and refuses the call forms without a plan by name", async () => {
    await agreesWithNode(`function own(s) { var escape = function (v) { return "mine:" + v; }; return escape(s); }
function param(unescape, s) { return unescape(s); }
var out = own("a b") + ":" + param(function (v) { return "p:" + v; }, "%41");`);
    expect(
      await abortBodies(
        `function spread(a) { return escape(...a); }\nfunction value() { return unescape; }\nvar out = "x";`,
      ),
    ).toEqual(
      expect.arrayContaining([
        'spread: ir/from-ast: direct call to "escape" has no exact AST-site plan in spread',
        'value: ir/from-ast: identifier "unescape" is not in scope in value',
      ]),
    );
  }, 120_000);
});
