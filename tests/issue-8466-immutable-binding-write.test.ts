// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8466 — a write to an immutable binding on the Prepared path. SetMutableBinding (§9.1.1.1.5): step 3, "If the binding
// for N in envRec has not yet been initialized, then throw a ReferenceError exception"; step 5, for an immutable
// binding, "If S is true, throw a TypeError exception". S is true for a strict binding (step 2), which every `const` is
// (CreateImmutableBinding(dn, true), §14.2.3); a function expression's own name is not
// (CreateImmutableBinding(name, false), §15.2.5), so there only strict code throws.
import { afterEach, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

/** `out` collects what each `check` threw (its constructor's name) or returned. */
const CHECK = `var out = "";
function check(f) { var r; try { r = String(f()); } catch (e) { r = e instanceof TypeError ? "T" : e instanceof ReferenceError ? "R" : "?"; } out += r + ";"; }
`;

it(
  "a write to a top-level const throws a TypeError after its operands and keeps the value",
  async () =>
    agreesWithNode(
      `${CHECK}
const n = 1, s = "a", o = {};
var steps = 0;
check(function () { n = steps = 5; });
check(function () { n = "text"; });
check(function () { n += 2; });
check(() => n++);
check(() => --n);
check(function () { s += "b"; });
check(function () { o = null; });
check(function () { [n] = [2]; });
check(function () { ({ n } = { n: 2 }); });
check(function () { ({ a: n } = { a: 2 }); });
check(function () { [...n] = [2]; });
check(function () { for (n of [2]); });
check(function () { for (n in { a: 1 }); });
check(function () { for (n in null); return "no step"; });
out += n + s + typeof o + steps;`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a write to a const of a function, a loop head and a closure throws, and so does a top-level one",
  async () =>
    agreesWithNode(
      `${CHECK}
check(function () { const c = 1; c = 2; });
check(function () { const c = "a"; (() => { c = "b"; })(); });
check(function () { for (const i = 0; i < 1; i++) {} });
check(function () { for (const x of [1]) x++; });
check(function () { for (const x in { a: 1 }) x = "b"; });
check(function () { var change; for (const x in { a: 1 }) change = function () { x = "b"; }; change(); });
check(function* () { const c = 1; c = 2; }().next.bind(1));
const top = 1;
try { top = 2; } catch (e) { out += e instanceof TypeError; }
var record = { top: 5 };
with (record) { top = 7; }
out += top + "" + record.top;`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a write before the initialization is a ReferenceError",
  async () =>
    agreesWithNode(
      `${CHECK}
var steps = 0;
check(function () { late = 1; });
check(function () { late += 1; });
check(function () { late = steps = 1; });
const late = 2;
check(function () { late = 1; });
out += late + "" + steps;`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a write to a function expression's own name is ignored in sloppy code and throws in strict code",
  async () =>
    agreesWithNode(
      `${CHECK}
var f = function nm() { nm = 1; return nm === f; };
check(f);
check(function nm() { return (nm = 1) + 1; });
check(function nm() { "use strict"; nm = 1; });
check(function nm() { (() => { nm = 1; })(); return 4; });
check(function nm() { "use strict"; (() => { nm = 1; })(); });
out += (function nm() { nm = 1; return 3; })();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a write to a class's name inside its body, or to a const that holds a class, throws and leaves the class",
  async () =>
    agreesWithNode(
      `${CHECK}
class A { m() { A = 1; } n() { return () => { A = 1; }; } }
const C = class { m() { return 1; } };
check(function () { new A().m(); });
check(function () { new A().n()(); });
check(function () { C = 1; });
out += (new A() instanceof A) + "" + new C().m();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a const that holds a function keeps it, and a function declaration reads and writes it",
  async () =>
    agreesWithNode(
      `${CHECK}
check(function () { k(); });
const h = (a) => a + 1;
function k() { h = null; }
function read() { return h(1); }
check(k);
check(read);
check(function () { h++; });
check(function () { h -= 1; });
check(function () { [h] = [1]; });
check(read);`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

// §B.3.2.1, step 1.a.ii.2: for a sloppy block function F, "If initializedBindings does not contain F and F is not
// "arguments", then Perform ! varEnv.CreateMutableBinding(F, false)".
it(
  "a sloppy block function's var hides the const and the function's own name; strict code makes none",
  async () =>
    agreesWithNode(
      `${CHECK}
const c = 1;
check(function () { { function c() {} } c = 4; return c; });
check(function () { if (1) { function c() {} } c = 4; return c; });
check(function () { switch (1) { case 1: function c() {} } c = 4; return c; });
check(() => { { function c() {} } c = 4; return c; });
check(function g() { { function g() {} } g = 4; return g; });
check(function () { "use strict"; { function c() {} } c = 4; });
out += c;`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

// §10.2.11, step 28.a: with parameter expressions, "A separate Environment Record is needed to ensure that closures created
// by expressions in the formal parameter list do not have visibility of declarations in the function body."
it(
  "a parameter's initializer writes the outer binding, whatever the body declares",
  async () =>
    agreesWithNode(
      `${CHECK}
const c = 1;
out += (function g(a = (g = 5)) { { function g() {} } return a; })();
out += (function g(a = g++) { { function g() {} } return a; })();
out += (function g(a = ([g] = [5])) { if (a) { function g() {} } return a.length; })();
check(function (a = (c = 5)) { var c = 2; return a; });
check(function (a = (c = 5)) { { function c() {} } return a; });
out += c;`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a closure shares the binding a write leaves unchanged",
  async () =>
    agreesWithNode(
      `${CHECK}
check(function () { const c = 1; const r = () => c; try { c = 2; } catch (e) { return e.name + r(); } });
check(function () { const c = 1; const r = () => c, w = () => { c = 3; }; try { w(); } catch (e) { return e.name + r(); } });
check(function nm() { return (() => { nm = 1; return nm; })() === nm; });
check(function nm() { return (() => nm++)(); });
check(function nm() { return nm -= 1; });
check(function nm() { "use strict"; nm++; });`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "strict += to the function name evaluates the RHS and both conversions before the write",
  async () =>
    agreesWithNode(
      `var out = "";
function check(f) { try { f(); } catch (e) { out += e.name + ";"; } }
check(function t() { "use strict"; t += 1; });
check(function t() {
  "use strict";
  t[Symbol.toPrimitive] = hint => { out += hint; return 2; };
  t += (out += "rhs", { valueOf() { out += "right"; return 3; } });
});
check(function t() {
  "use strict";
  t[Symbol.toPrimitive] = () => { throw new RangeError("conversion"); };
  t += 1;
});
check(function t() {
  "use strict";
  t[Symbol.toPrimitive] = () => { out += "too soon"; return 1; };
  t += (() => { throw new RangeError("operand"); })();
});`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it.each([
  ["a function's own name", "(function g() { g += 1; });", 'on the function "g" reads its source text'],
  ["a const that holds a function", "const h = () => 1; function f() { h += 1; }", 'on the function "h" reads'],
])("`+=` on %s is refused by name", async (_binding, source, detail) => {
  expect((await abortBodies(source, runnerOptions())).join()).toContain(detail);
});

it("a body's `var` of a function expression's own name is refused by name, also behind a write in the parameters", async () => {
  const aborts = await abortBodies("(function g(a = (g = 5)) { var g; return a; });", runnerOptions());
  expect(aborts.join()).toContain("redeclaration of 'g'");
});
