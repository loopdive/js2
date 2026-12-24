// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8898 — AsyncDisposableStack, `using` in a class static block and a resource's name before its declaration on the
// Prepared path. The expected lines are those of node 24, written out since node 22 parses no `await using`. A line that
// starts with a number was printed in that microtask, so an extra or a missing await changes it.
import { afterEach, expect, it, vi } from "vitest";
import { prints } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

/** `on` prints how a promise settles; `res` and `syn` make an async and a sync resource. */
const RESOURCES = `var tick = 0;
function ticks(n) { if (n) Promise.resolve().then(function () { tick++; ticks(n - 1); }); }
function say(s) { print(tick + " " + s); }
function on(name, promise) {
  promise.then(
    function (r) { say(name + " " + r); },
    function (e) { say(name + " threw " + show(e)); });
}
function show(e) { return e instanceof SuppressedError ? "S(" + show(e.error) + "," + show(e.suppressed) + ")" : e && e.name ? e.name : String(e); }
function res(name, e) { return { name: name, [Symbol.asyncDispose]() { say("async " + name + (this.name === name) + arguments.length); if (e) throw e; } }; }
function syn(name, e) { return { name: name, [Symbol.dispose]() { say("sync " + name + (this.name === name)); if (e) throw e; return { get then() { say("no then"); } }; } }; }
`;

it(
  "has AsyncDisposableStack with its methods, its getter, its brand and its subclasses",
  async () =>
    prints(
      `${RESOURCES}var S = AsyncDisposableStack;
print([typeof S, S.name, S.length, Object.prototype.toString.call(new S())].join());
var st = new S(); 
print([st.disposed, st.use(null), st.use(undefined), st.adopt(5, function (v) { say("adopt " + v + arguments.length + (this === undefined)); return Promise.reject("AD"); }), st.defer(function () { "use strict"; say("defer " + arguments.length); }), st.use(syn("s")).name].join());
st.use(res("r1"));
print(S.prototype[Symbol.asyncDispose] === S.prototype.disposeAsync);
var mv = st.move(); print([st.disposed, mv.disposed, mv instanceof S].join());
var pr = mv.disposeAsync(); print([mv.disposed, pr instanceof Promise].join());
on("dispose", pr); on("again", mv.disposeAsync());
["use", "defer", "adopt", "move"].forEach(function (n) { try { mv[n](null, function () {}); print("no"); } catch (e) { print(n + " " + e.name); } });
try { new S().defer(1); } catch (e) { print(e.name); }
try { new S().use({}); } catch (e) { print(e.name); }
try { S(); } catch (e) { print(e.name); }
try { S.prototype.use.call({}, null); } catch (e) { print(e.name); }
try { S.prototype.use.call(new DisposableStack(), null); } catch (e) { print(e.name); }
var get = Object.getOwnPropertyDescriptor(S.prototype, "disposed").get;
var sget = Object.getOwnPropertyDescriptor(DisposableStack.prototype, "disposed").get;
print([get.name, get.call(new S()), sget.call(new DisposableStack())].join());
[[get, new DisposableStack()], [sget, new S()], [get, 1], [get, {}]].forEach(function (p) { try { p[0].call(p[1]); print("no"); } catch (e) { print(e.name); } });
on("incompat", S.prototype.disposeAsync.call({})); on("incompat2", S.prototype.disposeAsync.call(3)); on("incompat3", S.prototype.disposeAsync.call(new DisposableStack()));
var e1 = new S(); on("empty", e1.disposeAsync());
var e2 = new S(); e2.use(null); on("null", e2.disposeAsync());
class T extends AsyncDisposableStack { constructor() { super(); this.k = 4; } }
var t = new T(); t.use(res("t")); print([t instanceof S, t.k, t.disposed].join()); on("sub", t.disposeAsync());
on("scoped", (async function () { await using s = new S(); s.defer(function () { say("deferred"); }); s.use(st); })());
ticks(60);`,
      `function,AsyncDisposableStack,0,[object AsyncDisposableStack]
false,,,5,,s
true
true,false,true
0 async r1true0
true,true
use ReferenceError
defer ReferenceError
adopt ReferenceError
move ReferenceError
TypeError
TypeError
TypeError
TypeError
TypeError
get disposed,false,false
TypeError
TypeError
TypeError
TypeError
true,4,false
0 async ttrue0
0 sync strue
0 again undefined
0 incompat threw TypeError
0 incompat2 threw TypeError
0 incompat3 threw TypeError
0 empty undefined
0 deferred
1 defer 0
1 null undefined
1 sub undefined
2 adopt 51false
3 scoped undefined
4 dispose threw AD`.split("\n"),
    ),
  SLOW,
);

it(
  "disposes the resources of a class's static blocks",
  async () =>
    prints(
      `${RESOURCES}class C { static x = 1; static { using a = syn("k"); print("b " + a.name + this.x); { using i = syn("i"); } } static y = print("after"); }
function f() { class D { static { using a = syn("fd"); try { using b = syn("t", "E"); } catch (e) { print(e); } } static { (async function () { await using z = res("z"); })(); } } return D; } f();
try { class E { static { using a = syn("e", "X"); throw "Y"; } } } catch (e) { print(show(e)); }
ticks(5);`,
      `b k1
0 sync itrue
0 sync ktrue
after
0 sync ttrue
E
0 sync fdtrue
0 async ztrue0
0 sync etrue
S(X,Y)`.split("\n"),
    ),
  SLOW,
);

it(
  "binds a resource's name at its block's entry: a use before the declaration throws",
  async () =>
    prints(
      `${RESOURCES}function name(f) { try { return String(f()); } catch (e) { return e.name; } }
print(name(function () { x; using x = null; }));
print(name(function () { var f = function () { return x; }; try { f(); } catch (e) { print("in " + e.name); } using x = null; return f(); }));
print(name(function () { { using r = syn("r"); using y = (y, null); } }));
print(name(function () { var g = function () { return z.name; }; { using z = syn("inner"); } return g(); }));
print(name(function (q) { var l = []; for (var i = 0; i < 2; i++) { l.push(function () { return q.name; }); using q = syn("q" + i); } return l[0]() + l[1](); }));
print(name(function () { return h(); function h() { return w; } using w = null; }));
print(name(function () { using w = null; return h(); function h() { return w; } }));
print(name(function () { var s = function () { x = 1; }; using x = null; s(); }));
print(name(function (k) { switch (k) { case 0: { using c = syn("c"); } case 1: return typeof c; } }));
var x = "outer"; { using x = syn("blk"); print(x.name); } print(x);
on("await", (async function () { var f = () => x.name; try { f(); } catch (e) { say(e.name); } await using x = res("ax"); say(f()); { x.name; await 0; await using x = res("in"); } })());
on("await2", (async function () { await using a = res("a2"); b; await using b = res("never"); })());
ticks(20);`,
      `ReferenceError
in ReferenceError
null
0 sync rtrue
ReferenceError
0 sync innertrue
ReferenceError
0 sync q0true
0 sync q1true
q0q1
ReferenceError
null
TypeError
undefined
blk
0 sync blktrue
outer
0 ReferenceError
0 ax
0 async axtrue0
0 async a2true0
1 await threw ReferenceError
1 await2 threw ReferenceError`.split("\n"),
    ),
  SLOW,
);
