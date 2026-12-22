// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8450 — `let x = null` or `let x;`, assigned a value the checker does not type inside a function. The binding holds
// the dynamic value. Each program prints as node does.
import { afterEach, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(program), SLOW);

agrees(
  "a script binding that starts at null",
  `let t = null; function f(x) { t = x; } function g() { return t; }
print(t); print(t + 1); print(g() === null);
f("a"); t += "b"; print(t); f(3); print(t * 3); t++; print(t + typeof t);
f([1, 2]); print(g()[1] + t.length); f(function () { return 5; }); print(t());
f(NaN); print(t === t); f(-0); print(1 / t); f(undefined); print(t);`,
);

agrees(
  "a script binding without an initializer, also after a store of another type",
  `let sv; var q = { get y() { throw 1; }, set y(v) { sv = v; }, m(x) { sv = x; return this; } };
print(sv); q.y = 23; print(sv); print(q.m("s") === q); print(sv);
let n; n = 1; function f(x) { n = x; } print(n + 1); f("1"); print(n + 1); f({ v: 4 }); print(n.v);
let me = null; var r = { m() { me = this; } }; r.m(); print(me === r);`,
);

agrees(
  "a promise's resolving function kept for later",
  `let unblock; var p = new Promise(function (resolve) { unblock = resolve; });
p.then(function (v) { print(v); }); unblock(7); print("sync");`,
);

agrees(
  "a local of a function",
  `function o(p) { let t = null; let u; const f = (x) => { t = x; u = x; }; const before = String(t) + u; f(p); return before + t.v + u.v; }
print(o({ v: 4 })); print(o({ v: "s" }));`,
);

agrees(
  "a store after numbers, strings or arrays does not land in a typed slot",
  `let n = null; n = 1; n += 1; let u = undefined; u = 1; u += 1; let b = null; b = true; let s = null; s = "a"; s += "b";
let a = null; a = [1, 2]; a.push(3); let i = null; let c = 0; c = 0;
function f(x) { n = x; u = x; b = x; s = x; a = x; i = x; }
for (let k = 0; k < 3; k++) n += k;
print(n + u + String(b) + s.length + a.length); print(i * 2); print([5, 6][i]);
f("1"); print(n + 1); print(u + 1); print(!b); print(s.length + a.length); print(i * 2); print([5, 6][i]); print(n < 9);
f(4294967296.5); print(n + 1); print(i | 0); print(s.length); print(u === n);
f([7]); print(n + 1); print(a.length); print(i * 2);`,
);

agrees(
  "a `const` that is null, and a typed function and local that read the binding",
  `const z = null; let t = null; function is(x) { return x === z; } function f(x) { t = x; } print(is(null)); print(is(undefined));
function twice(a) { return a * 2; } print(twice(1)); f("3"); print(twice(t)); f({}); print(twice(t));
function pick(p) { if (p) return 1; return t; } f("z"); print(pick(true) + 1); print(pick(false) + 1);
function local() { let k = 1; k = t; return k + 1; } print(local()); f(1); print(local());`,
);
