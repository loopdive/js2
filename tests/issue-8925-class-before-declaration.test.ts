// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8925 — on the standalone Prepared path a function finds a class that a statement further down its block declares
// (§14.2.3 step 3): a ReferenceError before the definition, the class after it.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    "a function before the class constructs it after the definition, and throws before it",
    `var out = (function () {
  const seen = [];
  function make(x) { return new A(x); }
  try { make(1); } catch (error) { seen.push(error.name); }
  try { new A(); } catch (error) { seen.push(error.name); }
  class A { constructor(x) { this.x = x; } }
  seen.push(make(3).x, make(3) instanceof A, make.length);
  return seen.join();
})();`,
  ],
  [
    "classes that name each other, in their methods and their static members",
    `var out = (function () {
  class B { static make() { return A.k; } other() { return new A(); } }
  class A { static k = 7; static next = A.k + 1; other() { return new B(); } }
  return [B.make(), A.next, new B().other() instanceof A, new A().other() instanceof B].join();
})();`,
  ],
  [
    "a static member that calls a function which reads the class under definition",
    `var out = (function () {
  const read = () => { try { return typeof A; } catch (error) { return error.name; } };
  class A { static early = read(); }
  return [A.early, read()].join();
})();`,
  ],
  [
    "a derived class whose name and parent are read before it, and a class that returns itself",
    `var out = (function () {
  const make = () => new D(1), self = () => D;
  class P { constructor(a) { this.a = a; } }
  class D extends P { constructor(a) { super(a); this.b = 2; } me() { return self() === D; } }
  const d = make();
  return [d.a, d.b, d instanceof P, d.constructor === D, self().name, d.me()].join();
})();`,
  ],
  [
    "a fresh class for each iteration, in a block of the script, and in a switch whose clause did not run",
    `var out = [];
for (let i = 0; i < 3; i++) { const get = () => new A().i(); class A { i() { return i; } } out.push(get()); }
{ function v() { return new G().v; } class G { get v() { return 5; } } out.push(v()); }
(function (k) { switch (k) { case 0: class S {} case 1: try { new S(); } catch (error) { out.push(error.name); } } })(1);
out = out.join();`,
  ],
  [
    "a captured boolean next to a captured binding that says whether it is initialized",
    `var out = (function () {
  let on = true;
  const flip = () => (on = !on), read = () => later, seen = [];
  try { read(); } catch (error) { seen.push(error.name); }
  const later = 3;
  return seen.concat(flip(), flip(), read()).join();
})();`,
  ],
])("agrees with node: %s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);
