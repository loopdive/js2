// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8814: parseInt and parseFloat as function values of the realm, against node.
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const PROGRAMS: readonly (readonly [behaviour: string, source: string])[] = [
  [
    "answers through a variable, call, apply, bind, Reflect.apply, a spread and an Array callback",
    `var sc = parseInt, f = parseFloat;
var out = [sc("12px"), sc("ff", 16), f("3.5e1x"), sc(), f(), sc.name, sc.length, f.name, f.length].join("|");
out += "|" + ["1", "2.5", "x"].map(parseFloat).join() + "|" + ["10", "10", "10"].map(parseInt).join();
out += "|" + sc.call(null, "0x1f") + "|" + f.apply(null, ["1.25"]) + "|" + sc.bind(null, "ff")(16);
out += "|" + Reflect.apply(sc, null, ["12"]) + "|" + sc(...["11", 2]) + "|" + (0, parseInt)("9z");`,
  ],
  [
    "converts the text, then the radix with ToInt32, and takes no [[Construct]]",
    `var out = "", log = "", p = parseInt;
var o = { toString: function () { log += "s"; return "z1"; }, valueOf: function () { log += "v"; return 36; } };
out += p(o, o) + log;
out += [p("10", 4294967298), p("10", 1), p("10", 37), p("10", NaN), p("10", "16"), p("0x10", 0), p(null, 36), p(1e21)];
out += 1 / p("-0");
try { p(Symbol()); out += "no"; } catch (e) { out += e.name; }
try { new p("1"); out += "no"; } catch (e) { out += e.name; }
out += ("prototype" in p) + typeof p;`,
  ],
  [
    "is the one function that Number holds too",
    `var out = "", N = Number;
out += (Number.parseInt === parseInt) + "," + (N.parseFloat === parseFloat) + "," + (parseInt === parseFloat);
out += "," + Number.parseInt("11", 2) + "," + N.parseFloat("1.5z") + "," + (parseInt === N.parseInt);
out += "," + typeof parseInt;`,
  ],
  [
    "serves Number's parsers in a program that names no global function",
    `var N = Number, q = N.parseInt, d = Object.getOwnPropertyDescriptor(Number, "parseFloat");
var out = Number.parseInt("3x") + "," + q("11", 2) + "," + ["4"].map(N.parseFloat) + "," + d.value("7.5");
out += "," + d.writable + d.enumerable + d.configurable;
N.parseInt = function () { return "w"; };
out += N.parseInt(1) + (delete N.parseInt) + typeof N.parseInt;`,
  ],
  [
    "leaves a member, a parameter or a local of the name to the program",
    `function local(s) { var parseFloat = function (v) { return "own" + v; }; return [s].map(parseFloat).join(); }
function given(parseFloat) { var f = parseFloat; return f("2"); }
var o = { parseInt: function (s) { return "m" + s; } }, pi = parseInt;
var out = local("1") + o.parseInt("5") + pi("3") + given(function (v) { return "p" + v; });`,
  ],
  [
    "reads a variable that takes another function after it",
    `var pick = parseInt, out = "" + pick("12px");
pick = function (s) { return "own" + s; }; out += pick("1");
pick = parseFloat; out += pick("1.5x");
function choose(whole) { return whole ? parseInt : parseFloat; }
out += choose(true)("2.5") + "," + choose(false)("2.5");`,
  ],
  [
    "keeps the number of a call by name beside the value",
    `var t = parseInt;
function sum(v) { var n = 0; n = parseInt(v); n += parseInt("2", 10); return n; }
function dynamic(v) { var n = 0; n = t(v); n += t("2"); return n; }
var out = sum("40") + "," + dynamic("40") + "," + typeof t("x") + (t("x") !== t("x"));`,
  ],
];

describe("#8814 parseInt and parseFloat as values on the Prepared path", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(PROGRAMS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    },
    240_000,
  );

  // A bare name reads the intrinsic, so a program that changes the global's property must not go on (#8679).
  it("stops a program that writes the global object's property, as for escape (#8612)", async () => {
    const source = `var keep = parseInt, g = globalThis; g.parseInt = function (s) { return "w" + s; }; parseInt("1");`;
    const frame = await abortsAtRunTime(source, runnerOptions(), undefined, (body) => runInNewContext(body, {}));
    expect(frame).toContain("unmodelled:%GlobalObject%");
  }, 240_000);
});
