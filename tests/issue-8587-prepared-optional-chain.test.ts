// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8587 — on the Prepared path an optional chain (§13.3.9) is `undefined` where the value before a `?.` is `undefined`
// or `null`, and skips the whole rest of the chain. Each compile takes seconds, so sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "a chain that starts the program, then reads of properties and elements",
  async () =>
    agrees(`
undefined?.x;
var symbol = Symbol("s"), made = { a: 3, zero: 0 };
made[symbol] = "sym";
function prop(o) { return o?.a; }
function element(o, k) { return o?.[k]; }
function deep(o) { return o?.a?.[0]?.b?.()?.c; }
var out = [prop(made), prop(null), prop(undefined), prop({}), prop(5), prop("x"), prop(false), prop(0), element(made, symbol),
  element("abc", 1), element([7], 0), element(null, "a"), made?.zero, "abc"?.length, [1, 2]?.length, (made?.a) * 2,
  deep({ a: [{ b: function () { return { c: 6 }; } }] }), deep({ a: [] }), deep(null), typeof prop(null)].join("|");`),
  SLOW,
);

it(
  "calls keep their receiver, and an optional call accepts only what is callable, `undefined` or `null`",
  async () =>
    agrees(`
var o = { v: 5, g: function (x) { return x + this.v; }, self: function () { return this; }, n: null, three: 3 };
function plain(x) { return x; }
function method(o) { return o?.g(2); }
function optional(o) { return o.g?.(2); }
function computed(o, k) { return o[k]?.(2); }
function value(f) { return f?.(4); }
function spread(o, ...rest) { return o?.g?.(...rest); }
function fails(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
var out = [method(o), method(null), optional(o), optional({}), (o.g)?.(2), computed(o, "g"), computed(o, "n"), value(plain),
  value(null), plain?.(9), spread(o, 7), spread(null, 7), o?.self()?.self().v, Math?.max(1, 5),
  fails(function () { return o.three?.(); }), fails(function () { return o?.missing(); }),
  fails(function () { return null.g?.(); })].join("|");`),
  SLOW,
);

it(
  "a skipped chain runs no key, argument or later link, and the base runs once",
  async () =>
    agrees(`
var log = "";
function note(name, value) { log += name; return value; }
function call(o) { return o?.g(note("a"), note("b")); }
function key(o) { return o?.[note("k", "x")]; }
function rest(o) { return o?.a.b.c; }
function broken(o) { return (o?.a).b; }
function assigns(o) { var n = 1; o?.g(n = 5); return n; }
function fails(f, o) { try { return f(o); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
call(null); call({ g: function () {} }); key(undefined); key({});
note("x", { a: { b: 1 } })?.a?.b;
var getter = { get a() { log += "g"; return null; } };
getter.a?.b; getter?.a?.b.c;
var o = { g: function () { log += "m"; } }, none = null;
o?.g(); none?.g(); o.g?.(); o.h?.();
function* gen(o) { yield o?.a; return o?.b(yield 2); }
var it = gen({ a: 1, b: function (x) { return x; } }), first = it.next().value;
it.next();
var out = [log, rest(undefined), fails(rest, {}), fails(broken, undefined), assigns(null), assigns({ g: function () {} }), first,
  it.next(7).value].join("|");`),
  SLOW,
);

it(
  "a discarded chain is skipped as a whole when it ends in a link without a `?.` of its own",
  async () =>
    agrees(`
var log = "", none = null;
var o = { f: function () { log += "f"; return function () { log += "i"; }; }, n: function () { log += "N"; },
  a: { n: function () { log += this === o.a ? "n" : "?"; }, list: [function () { log += "l"; }] } };
function calls(o) { o?.f()(); o?.["n"](); o?.a["n"](); o?.a.list[0](); o?.f()(log += "x"); return "end"; }
function called(f) { f?.()(); return "end"; }
function nested(o) { for (var i = 0; i < 2; i++, o?.f()()) { if (i) o?.f()(); else o?.a["n"](); } (() => { o?.f()(); })(); }
function parenthesized(o) { try { (o?.f())(); return "no error"; } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
none?.f()(); none?.a["n"]();
var skipped = [calls(null), calls(undefined), called(null), nested(null), log].join();
calls(o); called(o.f); nested(o); o?.f()(); o?.["n"]();
var out = [skipped, log, parenthesized(null)].join("|");`),
  SLOW,
);

it(
  "an optional call of a parenthesized chain and `delete` of a chain are refused by name",
  async () => {
    expect(await refusal(`function f(o) { return (o?.g)?.(2); } f(null);`)).toContain(
      "optional call of a parenthesized optional chain",
    );
    for (const chain of ["o?.a", "o?.a.b", "o?.[0][0]", "(o?.a.b)", "o?.a[o = 1]"])
      expect(await refusal(`function f(o) { return delete ${chain}; } f(null);`), chain).toContain("delete");
  },
  SLOW,
);

it(
  "`delete` of a member of a parenthesized chain is a plain delete",
  async () =>
    agrees(`
function f(o) { try { return String(delete (o?.a).b); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
var out = [f(null), f({ a: { b: 1 } })].join("|");`),
  SLOW,
);

it(
  "an awaited operand that holds a chain is refused by name, not by an invariant",
  async () => {
    for (const operand of ["p?.x", "(p?.x)", "s?.length + 1", "(s ? p?.x : 1)", "local"])
      expect(
        await refusal(
          `var r = 0; async function f() { const p = { x: 3 }, s = "abc", local = p?.x; r = await ${operand}; } f();`,
        ),
        operand,
      ).not.toContain("contradicts its semantic type");
  },
  SLOW,
);
