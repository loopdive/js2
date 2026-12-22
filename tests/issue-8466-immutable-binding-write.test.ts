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
  "a write to a const of a function, a loop head and a closure throws, and so does module code's own",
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

it("a nested closure that writes and reads a function expression's name stays the capture's named abort", async () => {
  const [abort] = await abortBodies("var out = '';\n(function nm() { (() => { nm = 1; return nm; })(); });");
  expect(abort).toContain('closure mutable capture "nm" has no cell in scope');
});
