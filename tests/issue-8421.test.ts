// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8421 — a throw of an async function's parameter binding rejects its promise (§15.8.4, §15.9.3); a generator's leaves the
// call (§15.5.2, §15.6.2). Each program prints as node does, a settled promise with the number of its microtask (`TICKS`).
import { afterEach, it, vi } from "vitest";
import { TICKS, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(TICKS + program), SLOW);

const BOOM = `function boom() { throw "boom"; }
`;

agrees(
  "defaults: taken, passed over, reading an earlier parameter, and throwing",
  `${BOOM}var d = async (a = 1) => a; on("default", d()); on("undefined", d(undefined)); on("given", d(5));
on("earlier", (async function (g = 3, f = () => g) { await 0; return f() + g; })());
var t = async function (a = boom()) { print("body"); return a; }; on("throws", t()); on("passed", t(2));
var w = async function (a = 1) { a += 1; await 0; return a; }; on("reassigned", w());
print("sync"); ticks(6);`,
);

agrees(
  "a default's closure over an earlier parameter outlives the binding that throws",
  `${BOOM}var keep; var f = async (a, g = (keep = function () { return a; }), b = boom()) => a;
on("throws", f(3)); print(keep()); ticks(4);`,
);

agrees(
  "patterns: nested, with a rest, of null, of a getter that throws, and with an iterator it closes",
  `${BOOM}var o = async function ({ a, b = a + 1 }, [c, ...r] = [7, 8, 9]) { await 0; b++; return a + b + c + r.length; };
on("nested", o({ a: 1 })); on("null", o(null)); on("getter", o({ get a() { return boom(); } }));
var it = {}; it[Symbol.iterator] = function () { return {
  next: function () { return { value: undefined, done: false }; }, return: function () { print("closed"); return {}; } }; };
on("closes", (async ([x = 1]) => x)(it)); on("closes a throw", (async ([x = boom()]) => x)(it));
print("sync"); ticks(6);`,
);

agrees(
  "methods of a class and an object",
  `${BOOM}class C { async m(a = this.k, { q } = { q: a }) { return a + q; } static async s([x] = boom()) { return x; } }
C.prototype.k = 4; on("method", new C().m()); on("static", C.s()); on("static given", C.s([3]));
var l = { async m({ x }) { return x; } }; on("literal", l.m()); print("sync"); ticks(6);`,
);

agrees(
  "a private method",
  `${BOOM}class C { async #m({ a }, b = boom()) { await 0; return a + b; } run(...p) { return this.#m(...p); } }
on("private", new C().run({ a: 1 }, 2)); on("private null", new C().run(null)); on("private throws", new C().run({}));
print("sync"); ticks(6);`,
);

agrees(
  "parameters bound in the `try` that a closure shares and the body or the closure writes",
  `${BOOM}var p = async function ({ x }, [y] = [1]) { var g = () => x + y; x = 9; await 0; y++; return g(); };
on("pattern", p({ x: 1 })); on("pattern throws", p({ get x() { return boom(); } }));
class A { async m({ x }) { var g = () => x++; g(); await 0; return x; } } on("method", new A().m({ x: 1 }));
var q = async (a = 1, ...r) => { var g = () => { a += r.length; }; g(); await 0; g(); return a; }; on("default", q(undefined, 2, 3));
on("arrow", (async ({ a }) => (a += 1, [() => a][0]()))({ a: 1 })); print("sync"); ticks(6);`,
);

agrees(
  "a generator's binding throws out of the call, sync or async",
  `${BOOM}async function* g(a = boom()) { yield a; }
function* h({ a }) { yield a; }
try { g(); print("no"); } catch (e) { print(e); }
try { h(null); print("no"); } catch (e) { print(e instanceof TypeError); }
on("given", g(1).next()); ticks(6);`,
);
