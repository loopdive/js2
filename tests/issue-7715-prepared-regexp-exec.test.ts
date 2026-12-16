// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7715 — on the Prepared path `RegExp.prototype.exec` is the realm's RegExpBuiltinExec: the brand check, ToString of
// the subject, ToLength(lastIndex), the shared VM search and, on a match, an Array of the captures (`undefined` for a
// group that did not participate) with `index`, `input` and `groups`. A miss is `null` and resets a global or sticky
// `lastIndex`. Each compile takes about 20 s, so the sub-checks are batched. Named capture support and the d-flag refusal are covered in
// tests/issue-7364-prepared-named-refusals.test.ts.
import { afterEach, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, runPrepared } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it.each([
  [
    "in a program with no function value",
    `var re = /a+/g;
function f(input) { re.lastIndex = 0; var m = re.exec(input); return m === null ? -1 : m.index; }
if (f("xaa") !== 1) throw new Error("bad");`,
  ],
  [
    "in a program with a function value",
    `var re = /a+/g; var g = function (s) { return s; };
function f(input) { re.lastIndex = 0; var m = re.exec(input); return m === null ? -1 : m.index; }
if (f(g("xaa")) !== 1) throw new Error("bad");`,
  ],
])(
  "the issue's repro %s returns",
  async (_, source) => {
    expect(await abortBodies(source)).toEqual([]);
    expect(await runPrepared(source)).toBe("returned");
  },
  SLOW,
);

it(
  "acorn's shapes, a miss, sticky and non-global lastIndex, and an unmatched group agree with node",
  async () =>
    agreesWithNode(`var skipWhiteSpace = /(?:\\s|\\/\\/.*|\\/\\*[^]*?\\*\\/)*/g;
skipWhiteSpace.lastIndex = 2;
var m = skipWhiteSpace.exec("  /* c */ x = 1");
var out = m[0] + "," + m.index + "," + skipWhiteSpace.lastIndex;
var literal = /^(?:'((?:\\\\[^]|[^\\\\'])*?)'|"((?:\\\\[^]|[^\\\\"])*?)")/;
var m2 = literal.exec("\\"use strict\\"");
out += "," + (m2[1] === undefined) + "," + m2[2] + "," + m2.length + "," + m2.input + "," + m2.index;
out += "," + literal.lastIndex;
var g = /b/g;
g.lastIndex = 5;
out += "," + (g.exec("abc") === null) + g.lastIndex;
var y = /a/y;
out += "," + (y.exec("ba") === null) + y.lastIndex;
y.lastIndex = 1;
out += "," + y.exec("ba")[0] + y.lastIndex;
var n = /a(b)?/;
n.lastIndex = 7;
var m3 = n.exec("xxab");
out += "," + m3.index + m3[1] + n.lastIndex + (n.exec("zzz") === null) + n.lastIndex;
var m4 = /(a)|(b)/.exec("b");
out += "," + m4.length + m4[1] + m4[2] + m4.hasOwnProperty("index") + m4.hasOwnProperty("groups");
out += m4.propertyIsEnumerable("input") + (m4.groups === undefined) + Array.isArray(m4);
out += "," + /a(b)/.exec("zab").join("/");`),
  SLOW,
);

it(
  "a non-RegExp object receiver throws TypeError; ToString runs once; .test is unchanged",
  async () =>
    agreesWithNode(`var out = "";
var o = Object.create(/a/);
try { o.exec("a"); out += "no"; } catch (e) { out += e instanceof TypeError; }
var re = /x/;
re.exec = function (s) { return null; };
out += "," + re.test("x") + /x/.test("x") + /a/g.test("ba");
var calls = 0;
var p = { toString: function () { calls++; return "ab"; } };
var r2 = /b/g;
function ex(r, v) { return r.exec(v); }
out += "," + ex(r2, p).index + calls + r2.lastIndex;
var r3 = /(a)/g;
var m = ex(r3, "aXa");
out += "," + m.index + r3.lastIndex + ex(r3, "aXa").index + r3.lastIndex + (ex(r3, "aXa") === null) + r3.lastIndex;`),
  SLOW,
);
