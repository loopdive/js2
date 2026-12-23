// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8814: parseInt, parseFloat, isNaN and isFinite called through a value or a member, against node.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

describe("#8814 the global functions through a value on the Prepared path", () => {
  afterEach(() => vi.restoreAllMocks());

  it(
    "answers a variable, call, apply, bind, Reflect.apply, a spread and an Array callback",
    () =>
      agrees(`var sc = parseInt, f = parseFloat;
var out = [sc("12px"), sc("ff", 16), f("3.5e1x"), sc(), f(), sc.name, sc.length, f.name, f.length].join("|");
out += "|" + ["1", "2.5", "x"].map(parseFloat).join() + "|" + ["10", "10", "10"].map(parseInt).join();
out += "|" + sc.call(null, "0x1f") + "|" + f.apply(null, ["1.25"]) + "|" + sc.bind(null, "ff")(16);
out += "|" + Reflect.apply(sc, null, ["12"]) + "|" + sc(...["11", 2]) + "|" + (0, parseInt)("9z");`),
    120_000,
  );

  it(
    "converts the text, then the radix with ToInt32, and takes no [[Construct]]",
    () =>
      agrees(`var out = "", log = "", p = parseInt;
var o = { toString: function () { log += "s"; return "z1"; }, valueOf: function () { log += "v"; return 36; } };
out += p(o, o) + log;
out += [p("10", 4294967298), p("10", 1), p("10", 37), p("10", NaN), p("10", "16"), p("0x10", 0), p(null, 36), p(1e21)];
out += 1 / p("-0");
try { p(Symbol()); out += "no"; } catch (e) { out += e.name; }
try { new p("1"); out += "no"; } catch (e) { out += e.name; }`),
    120_000,
  );

  it(
    "isNaN and isFinite convert through a value, where Number's own do not",
    () =>
      agrees(`var n = isNaN, f = isFinite, N = Number.isNaN, F = Number.isFinite, out = "";
var o = { valueOf: function () { return "x"; } };
out += [n(), n("1"), n("x"), n(undefined), n(null), n(o), f(), f("1"), f(1 / 0), f(null), f(NaN), f("Infinity")];
out += [N("x"), N(NaN), F("1"), F(1), Number.isInteger(5), Number.isInteger(5.5), Number.isSafeInteger(2 ** 53)];
out += [1, NaN, "x", "2"].filter(isNaN).length + ["1", "z"].map(isFinite).join() + (n === N);
try { n(Symbol()); out += "no"; } catch (e) { out += e.name; }`),
    120_000,
  );

  it(
    "is the one function Number and the global object hold",
    () =>
      agrees(`var out = "", N = Number;
out += (Number.parseInt === parseInt) + "," + (N.parseFloat === globalThis.parseFloat);
out += "," + Number.parseInt("11", 2) + "," + N.parseFloat("1.5z") + "," + globalThis.parseInt("7x");
out += "," + globalThis.isNaN("q") + "," + typeof parseInt;`),
    120_000,
  );

  it(
    "serves Number's parsers in a program that names no global function",
    () =>
      agrees(`var N = Number, q = N.parseInt, d = Object.getOwnPropertyDescriptor(Number, "parseFloat");
var out = Number.parseInt("3x") + "," + q("11", 2) + "," + ["4"].map(N.parseFloat) + "," + d.value("7.5");
out += "," + d.writable + d.enumerable + d.configurable;
N.parseInt = function () { return "w"; };
out += N.parseInt(1) + (delete N.parseInt) + typeof N.parseInt;`),
    120_000,
  );

  it(
    "leaves a member or a local of the name to the program",
    () =>
      agrees(`function local(s) { var parseFloat = function (v) { return "own" + v; }; return [s].map(parseFloat).join(); }
var o = { parseInt: function (s) { return "m" + s; }, isNaN: isNaN }, pi = parseInt;
var out = local("1") + o.parseInt("5") + o.isNaN("5") + pi("3");`),
    120_000,
  );

  it(
    "reads the live property once the program stores another function",
    () =>
      agrees(`var keep = parseInt, g = globalThis;
g.parseInt = function (s) { return "w" + s; };
var out = ["2"].map(parseInt).join() + keep("1");`),
    120_000,
  );

  it("keeps a call of eval through a value the run-time abort", async () => {
    await abortsAtRunTime(
      `var e = eval, out = "" + e("1");`,
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
    );
    expect(await abortBodies(`var e = eval, out = typeof e;`, runnerOptions())).toEqual([]);
  }, 120_000);
});
