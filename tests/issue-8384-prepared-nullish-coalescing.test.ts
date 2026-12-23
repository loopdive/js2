// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8384 — on the Prepared path `a ?? b` (§13.13.1) takes its right operand exactly where the left one is `undefined` or
// `null`, for operands of any type. Each compile takes seconds, so sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "a dynamic left operand yields itself unless it is `undefined` or `null`",
  async () =>
    agrees(`
function pick(a, b) { return a ?? b; }
var object = {}, callable = function () {}, symbol = Symbol("s");
var out = [pick(null, 1), pick(undefined, 2), pick(0, 3), Object.is(pick(-0, 3), -0), pick(NaN, 3), pick("", 3),
  pick(false, 3), pick(object, 3) === object, pick(callable, 3) === callable, pick(symbol, 3) === symbol,
  pick(null, undefined), pick(undefined, null), pick(object.missing, "m")].join("|");`),
  SLOW,
);

it(
  "a typed left operand, a mixed pair and a nested `??` agree with Node",
  async () =>
    agrees(`
function one() { return 1; }
var number = one() ?? "x", made = {} ?? 1, closure = function () { return 5; } ?? 1;
var out = [number + 1, 1 ?? 2, "x" ?? "y", true ?? "t", 1 ?? "one", null ?? 3, undefined ?? "u", void 0 ?? 4, typeof made,
  closure(), null ?? undefined ?? 6, (null ?? 0) || 7, (undefined && 1) ?? 8, (null ?? undefined) === null, (undefined ?? null) === null,
  1 | null ?? 9].join("|");`),
  SLOW,
);

it(
  "the left operand runs once and the right one only when it is taken",
  async () =>
    agrees(`
var log = "";
function note(name, value) { log += name; return value; }
var o = { get p() { log += "p"; return null; }, q: 0 };
note("a", 1) ?? note("b", 2);
note("c", null) ?? note("d", 2);
o.p ?? note("e", 2);
o.q ?? note("f", 2);
var threw = "";
try { (function () { throw "left"; })() ?? note("g", 1); } catch (e) { threw = e ?? "none"; }
try { throw null; } catch (e) { threw += e ?? "none"; }
var out = log + "|" + threw;`),
  SLOW,
);

it(
  "a right operand suspends a generator, writes a binding and closes over one",
  async () =>
    agrees(`
function* g(a) { var x = a ?? (yield 1); return x; }
var it = g(null), first = it.next().value, resumed = it.next(8).value;
var b = 0;
function write(a) { a ?? (b = 2); return b; }
function closing(a) { return a ?? function () { return a; }; }
var out = [first, resumed, g(4).next().value, write(1), write(null), closing(null)() === null].join("|");`),
  SLOW,
);

it(
  "the value reaches a condition, an operand, a member call, a default, a property key and a class method",
  async () =>
    agrees(`
function condition(a) { if (a ?? true) return "yes"; return "no"; }
function negated(a) { return !(a ?? 0); }
function sum(a, b) { return (a ?? 1) + (b ?? "s"); }
function dflt(a, b = a ?? 4) { return b; }
function member(day, date) { var expected = day ?? date.with({ day: 1 }).day; return expected; }
var date = { with: function (fields) { return { day: fields.day + 1 }; } };
var keyed = { [null ?? "k"]: 1 };
class C { m(a) { return a ?? this.d; } get d() { return "d"; } }
var arrow = (a) => a ?? (() => a)();
var out = [condition(null), condition(0), negated(null), negated(3), sum(), sum(2, 3), sum(null, 3), dflt(), dflt(3),
  member(5, date), member(null, date), keyed.k, new C().m(), new C().m(0), arrow(null), [1, null].map((x) => x ?? "h"),
  (null ?? date).with({ day: 8 }).day].join("|");`),
  SLOW,
);
