// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8591 — `using` declarations on the Prepared path. The expected answers are written out from the specification, since
// node 22 does not parse the declaration; node 25 gives the same ones.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

const answers = (body: string, expected: string) => agreesWithNode(body, true, runnerOptions(), () => expected);
/** A log and a resource that writes its name there when it is disposed, as source every program below shares. */
const RESOURCE = `var log = [];
function res(name) { return { name: name, [Symbol.dispose]() { log.push(name + (this.name === name)); } }; }\n`;

it(
  "disposes a block's resources in reverse at its end, for every completion",
  async () =>
    answers(
      `${RESOURCE}{ using a = res("a"), b = res("b"); log.push(a.name + b.name); using none = null; using c = res("c"); }
function f(kind) {
  for (var i = 0; i < 3; i++) {
    using r = res(kind + i);
    if (kind === "return") return log.push("body");
    if (kind === "break") break;
    if (kind === "continue") continue;
    log.push("end");
  }
  return -1;
}
var results = [f("return"), f("break"), f("continue"), f("x")];
function tail() { using t = res("t"); return log.push("tail"); }
function last() { log.push("before"); using t = res("last"); }
results.push(tail(), last());
var out = results.join() + ";" + log.join();`,
      "5,-1,-1,-1,17,;ab,ctrue,btrue,atrue,body,return0true,break0true,continue0true,continue1true,continue2true," +
        "end,x0true,end,x1true,end,x2true,tail,ttrue,before,lasttrue",
    ),
  SLOW,
);

it(
  "throws one error as it is, chains several and disposes what an initializer left",
  async () =>
    answers(
      `${RESOURCE}function bad(e) { return { [Symbol.dispose]() { log.push("bad"); throw e; } }; }
function thrown(f) { try { f(); } catch (e) { return e; } return "none"; }
var one = {}, two = {}, three = {};
var only = thrown(function () { using r = bad(one); });
var body = thrown(function () { using r = res("r"); throw two; });
var chain = thrown(function () { using x = bad(one); using y = bad(two); throw three; });
var init = thrown(function () { using x = res("x"); using y = (function () { throw one; })(); });
var kinds = [1, {}, { [Symbol.dispose]: 1 }].map(function (v) { return thrown(function () { using x = v; }).name; });
var out = [only === one, body === two, chain instanceof SuppressedError, chain.error === one,
  chain.suppressed instanceof SuppressedError, chain.suppressed.error === two, chain.suppressed.suppressed === three,
  init === one].concat(kinds, log).join();`,
      "true,true,true,true,true,true,true,true,TypeError,TypeError,TypeError,bad,rtrue,bad,bad,xtrue",
    ),
  SLOW,
);

it(
  "disposes a loop head's resource after the loop, a for-of head's after each step, and a generator's on return",
  async () =>
    answers(
      `${RESOURCE}for (using h = res("head"), i = null; log.length < 2; ) log.push("step");
for (using x of [res("p"), res("q")]) log.push(x.name);
outer: for (using x of [res("m"), res("n")]) { for (;;) { log.push("in"); continue outer; } }
function* g() { using a = res("g"); yield 1; { using b = res("inner"); yield 2; } yield 3; }
for (var v of g()) { log.push(v); }
for (var w of g()) { log.push(w); if (w === 2) break; }
var it = g(); it.next(); try { it.throw("t"); } catch (e) { log.push(e); }
var out = log.join();`,
      "step,step,headtrue,p,ptrue,q,qtrue,in,mtrue,in,ntrue,1,2,innertrue,3,gtrue,1,2,innertrue,gtrue,gtrue,t",
    ),
  SLOW,
);

it(
  "binds the name in its block, read by closures and disposed as a DisposableStack",
  async () =>
    answers(
      `${RESOURCE}var stack, read;
{ using s = new DisposableStack(); stack = s; s.defer(function () { log.push("deferred"); }); read = function () { return s === stack; }; }
var f = (function () { using g = undefined; { using g = res("shadow"); log.push(g.name); } return g; })();
{ using h = { [Symbol.dispose]: function () {}, a: 1 }; var kept = h.a; }
var out = [read(), stack.disposed, f, kept].concat(log).join();`,
      "true,true,,1,deferred,shadow,shadowtrue",
    ),
  SLOW,
);

it(
  "keeps a value a generator read inside a try when the variable is written after it",
  async () =>
    answers(
      `var log = [];
function* g() { var a = null; try { a = "x"; yield 1; var t = a; a = "n"; log.push(t, a); a = "y"; log.push(a + (a = "z") + a); } catch (e) {} finally { log.push(t + a); } }
for (var v of g()) log.push(v);
var out = log.join();`,
      "1,x,n,yzz,xz",
    ),
  SLOW,
);
