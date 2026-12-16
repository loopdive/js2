// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7699 / #7808 — runtime RegExp construction and cloning through the Prepared standalone path.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  runPrepared,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it(
  "acorn's constructions (a class from concatenation, wordsRegexp, readRegexp) agree with node",
  async () =>
    agreesWithNode(`var nonASCIIidentifierStartChars = "\\xaa\\xb5\\xba\\xc0-\\xd6\\xd8-\\xf6\\u0370-\\u0374";
var nonASCIIidentifierStart = new RegExp("[" + nonASCIIidentifierStartChars + "]");
var out = "" + nonASCIIidentifierStart.test("\\xb5") + nonASCIIidentifierStart.test("a");
out += nonASCIIidentifierStart.test("\\u0371");
function wordsRegexp(words) { return new RegExp("^(?:" + words + ")$"); }
var parser = { keywords: wordsRegexp("break|case|catch") };
parser.reserved = wordsRegexp("enum");
out += "," + parser.keywords.test("case") + parser.keywords.test("cases") + parser.reserved.test("enum");
function readRegexp(p, f) {
  var value;
  try { value = new RegExp(p, f); } catch (e) { return e instanceof SyntaxError ? "S" + e.name : "?"; }
  return value;
}
out += "," + readRegexp("(", "") + readRegexp("a", "gg") + readRegexp("a", "x") + typeof readRegexp("a+", "g");
var g = readRegexp("a+", "g");
out += "," + g.lastIndex + g.test("baab") + g.lastIndex;
var m = g.exec("caaa aa");
out += "," + m[0] + m.index + g.lastIndex + g.exec("caaa aa").index;`),
  SLOW,
);

it(
  "the call form, absent and non-string arguments, flags and the object's identity agree with node",
  async () =>
    agreesWithNode(`var out = "" + RegExp("a").test("cat") + new RegExp().test("") + new RegExp(undefined, undefined).test("x");
out += new RegExp(1).test("21") + new RegExp(null).test("null");
out += "," + new RegExp("A", "i").test("a") + new RegExp("^b", "m").test("a\\nb") + new RegExp("a.c", "s").test("a\\nc");
out += "," + Object.prototype.toString.call(new RegExp("a")) + (new RegExp("a") instanceof RegExp);
out += new RegExp("a") === new RegExp("a");
var calls = "";
var p = { toString: function () { calls += "p"; return "b"; } };
var f = { toString: function () { calls += "f"; return "y"; } };
var y = new RegExp(p, f);
try { RegExp({ toString: function () { throw "pattern"; } }, { toString: function () { calls += "!"; return ""; } }); }
catch (e) { out += "," + e + calls; }
try { new RegExp("a", { toString: function () {} }); } catch (e) { out += "," + (e instanceof SyntaxError); }
out += "," + calls + y.test("ab") + y.lastIndex + y.test("b") + y.lastIndex;
out += "," + new RegExp("(?<n>a)").test("ba");`),
  SLOW,
);

it(
  "an invalid pattern or flag is a SyntaxError, caught without reading or uncaught; lastIndex is an own data property",
  async () => {
    await agreesWithNode(`var out = "";
try { new RegExp("[z-a]"); out += "no"; } catch (e) { out += "c"; }
try { RegExp("a", "q"); out += "no"; } catch (e) { out += "c"; }
try { new RegExp("a{2,1}"); out += "no"; } catch (e) { out += e instanceof SyntaxError; }
var d = Object.getOwnPropertyDescriptor(new RegExp("a", "g"), "lastIndex");
out += "," + d.value + d.writable + d.enumerable + d.configurable;`);
    const uncaught = `new RegExp("a{2,1}");`;
    expect(() => new Function(uncaught)()).toThrow(SyntaxError);
    expect(await runPrepared(uncaught)).toBe("threw");
  },
  SLOW,
);

const OUTSIDE = "RegExp pattern outside the run-time compiler";
it(
  "supports a named constructor alongside an independent exec and dynamic General_Category",
  async () => {
    await agreesWithNode(String.raw`function make(p, flags) { return new RegExp(p, flags); }
var named = make("(?<n>a)", "");
var out = /b/.exec("b")[0] + ":" + named.exec("a").groups.n;
out += ":" + make("\\p{L}", "u").test("é");`);
  },
  SLOW,
);
it.each([
  ["a v-flag pattern", `var r = new RegExp("a", "v");`, OUTSIDE],
  [
    "a d flag where exec is called",
    `var r = new RegExp("a", "d"); var m = r.exec("a");`,
    "RegExp whose exec result needs indices (d flag)",
  ],
])(
  "%s is the run-time abort",
  async (_, source, reason) => {
    expect(await abortBodies(source)).toEqual([]);
    await abortsAtRunTime(source, runnerOptions(), reason);
  },
  SLOW,
);

it(
  "matches runtime anchored word alternatives and preserves ordinary RegExp syntax and capture results",
  async () =>
    agreesWithNode(`function pattern(body, flags) { return new RegExp("^(?:" + body + ")$", flags); }
var words = pattern("a|aa|abc_12||ajwvwfdo|a", "");
// These distinct eight-unit strings have the same 32-bit FNV-1a hash.
var out = "" + words.test("ajwvwfdo") + words.test("toxfurnt") + words.test("abc_12")
  + words.test("ab") + words.test("aa") + words.test("a") + words.test("") + words.test("a\\n");
var m = words.exec("aa"); out += ":" + m[0] + ":" + m.index + ":" + m.length;
out += ":" + words.lastIndex;
out += ":" + pattern("a|b", "i").test("B") + pattern("a.|b", "").test("ax")
  + pattern("a\\\\|b|c", "").test("a|b") + pattern("a|[a-z]", "").test("z")
  + pattern("a|é", "").test("é") + pattern("(a)|b", "").exec("a")[1];
var g = pattern("a|b", "g"); g.lastIndex = 1; out += ":" + g.test("a") + ":" + g.lastIndex;
var syntax = false; try { pattern("a|(", ""); } catch (e) { syntax = e instanceof SyntaxError; }
out += ":" + syntax;`),
  SLOW,
);

it(
  "distinguishes function calls from construction and reads the internal source and flags",
  async () =>
    agreesWithNode(`var rx = /a/gi; rx.lastIndex = 3;
var trace = {value: ""};
var out = String(RegExp(rx) === rx) + (RegExp(rx, undefined) === rx);
Object.defineProperty(rx, "source", {get: function () {throw "source";}});
Object.defineProperty(rx, "flags", {get: function () {throw "flags";}});
Object.defineProperty(rx, "constructor", {get: function () {trace.value += "c"; return Object;}});
var a = new RegExp(rx); var b = RegExp(rx); var c = RegExp(rx, "");
out += ":" + (a !== rx) + (b !== rx) + (c !== rx) + ":" + trace.value;
out += ":" + a.lastIndex + b.lastIndex + rx.lastIndex + ":" + a.test("A") + b.test("A") + c.test("A");
var raw = new RegExp("[/]", "g"); out += ":" + new RegExp(raw, "i").test("/");`),
  SLOW,
);
