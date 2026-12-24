// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8450 — `let x = null` or `let x;`, assigned a value the checker does not type inside a function. The binding holds
// the dynamic value. Each program prints as node does.
import { afterEach, expect, it, vi } from "vitest";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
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

// The checker types a read by the last store it sees; the store in the called function comes after it.
const NARROWED = `function r1() { t = 1; set("7"); return t; } print(r1()); print(typeof r1()); print(r1() + 1);
function r2(c) { t = true; set("no"); return c ? t : 2; } print(r2(true));
function r3() { let k = 1; t = 1; set("7"); k = t; var m = k; return m; } print(r3() + 1);
function r4() { t = 1; set("7"); const g = () => t; return g(); } print(r4() + 1);
function r5() { t = 1; set("7"); const o = { v: t }; return o.v + [t][0]; } print(r5());
function r6() { t = false; set(0); let k; return (k = t); } print(r6());
function r7() { t = "ab"; set([1, 2]); return t.length; } print(r7());
function r8() { t = 1; set("7"); t += 1; return t; } print(r8()); print(r1() === 1);
function r9() { if (typeof t === "number") { set("7"); return t; } return 0; } set(1); print(r9() + 1);`;

agrees(
  "a read the checker narrows, after a store of a parameter",
  `let t = null; function set(x) { t = x; }\n${NARROWED}`,
);

agrees(
  "a read the checker narrows, after a store of a literal, through a setter and in a callback",
  `let t; function set() { t = "7"; } function r() { t = 1; set(); return t; } print(r() + 1);
let u = null; const o = { set v(x) { u = x; } }; function q() { u = 1; o.v = "7"; return u; } print(q() + 1);
let last = null; function each(xs, cb) { for (let i = 0; i < xs.length; i++) cb(xs[i]); }
function find(xs) { last = 0; each(xs, function (x) { last = x; }); return last; } print(find(["a", "b"]));`,
);

// Where every store in the program has the type the checker reads, the read keeps it: the receivers are typed slots.
agrees(
  "a read whose binding only ever gets numbers or only booleans, into typed slots",
  `let t = null; function n() { t = 2; return t; } const w = n(); print(w + 1); let v = n(); v = v + 1; print(v);
let z = 0; z = n(); print(z + 1); for (let i = 0; i < 3; i++) z += n(); print(z);
function sum() { let s = 0; for (let i = 0; i < 3; i++) s += n(); return s; } print(sum());
function product() { const a = n(); let b = 1; b = n(); return a * b; } print(product());
let on = null; function f() { on = true; return on; } if (f()) print("y"); const b = f(); print(b === true);
let k = null; function g() { k = 1; if (typeof k === "number") return k; return 0; } const r = g(); print(r + 1);
let id = null; function reset() { id = 0; return id; } let cur = reset(); cur++; print(cur);`,
);

agrees(
  "a read whose binding gets another type from a store elsewhere stays dynamic",
  `function check(value) { print(value); print(typeof value); }
let a = null; function ra() { a = null; } function fa() { a = 1; ra(); return a; } check(fa());
let b = null; function rb() { b = undefined; } function fb() { if (typeof b === "number") { rb(); return b; } return 0; }
b = 1; check(fb());
let c = null; function rc() { for (c of ["q"]); } function fc() { c = 1; rc(); return c; } check(fc());
let d = null; function rd() { d++; } function fd() { d = true; rd(); return d; } check(fd());
let e = null, u = null; function re() { u = "s"; e = u; } function fe() { e = 1; re(); return e; } check(fe());`,
);

// Each stands alone: a second binding of the same program can change the slot the first one gets.
const TYPED_TARGETS = [
  "var i; var s = 0; for (i = 0; i < 4; i++) s += i; print(s); print(i);",
  "let n; n = 5; let s = 1; s = n; print(s); print(n);",
  "let b; let r = false; b = true; r = b; print(r); print(b);",
  "let t; let z = 0; function g() { t = 1; z += t; return z; } print(g()); print(t);",
  "let t = null, u = null; function c() { t = u; u = t; } c(); const k = t; print(k); print(u);",
];
for (const program of TYPED_TARGETS) agrees(`a typed binding takes the read: ${program}`, program);

it(
  "a function of another module that returns such a read",
  async () => {
    const files = {
      "./a.js": 'import { n } from "./b.js"; const w = n(); if (w + 1 !== 3) throw 1;',
      "./b.js": "let t = null; export function n() { t = 2; return t; }",
    };
    const result = await compileMulti(files, "./a.js", {
      ...runnerOptions(),
      scriptGoal: false,
      deferTopLevelInit: true,
    });
    expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    const { exports } = instantiatePreparedArtifact(result).instance;
    expect(() => (exports.__module_init as () => void)()).not.toThrow();
  },
  SLOW,
);

it(
  "a value stored in a binding whose type the checker did not find is not `any`: refused",
  async () => {
    const program =
      "function g(n: number) { return n + 1; } function f(x) { let v: Missing = x; return g(v); } f('3');";
    const result = await compileAfterRpc(program, { ...runnerOptions(), fileName: "test.ts" });
    const reasons = [
      ...result.errors.map(({ message }) => message),
      ...(result.success ? (requiredPreparedAbortBodies(result) ?? []).map(({ detail }) => detail) : []),
    ];
    expect(reasons.join()).toContain("a dynamic value flows into");
  },
  SLOW,
);
