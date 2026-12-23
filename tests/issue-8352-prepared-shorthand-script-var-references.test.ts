// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8352 — in a Script that observes the global object, the name in a shorthand `{ a }` is a reference to the variable
// `a`, whose storage is a property of that object: not to the property `a` of the literal.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), scriptRealmOut);

it(
  "assignment patterns and object literals reach the Script var by its shorthand",
  async () =>
    agrees(`var a, b;
({ a, b = 7 } = { a: 5 });
var out = [a, this.a, b, this.b].join();
for ({ a } of [{ a: 1 }, { a: 2 }]) out += "|" + a + this.a;
var copy = { a, b };
out += "|" + copy.a + copy.b;
function shadow(a) { ({ a } = { a: 9 }); return a; }
out += "|" + shadow(3) + a;`),
  SLOW,
);

it(
  "a sloppy shorthand write creates the global property of an undeclared name, a strict one throws",
  async () =>
    agrees(`({ made } = { made: 4 });
({ defaulted = 6 } = {});
var out = [made, this.made, defaulted, "defaulted" in this].join();
try { (function () { "use strict"; ({ missing } = { missing: 1 }); })(); } catch (e) {
  out += "|" + (e instanceof ReferenceError) + ("missing" in this);
}`),
  SLOW,
);

it(
  "a block function's var is written and read under the global object's name",
  async () =>
    agrees(`{ function f() { return 1; } }
var copy = { f };
var out = "" + copy.f() + this.f();
({ f } = { f: 4 });
out += "|" + f + this.f;
f = 5;
out += "|" + f + this.f;`),
  SLOW,
);

it(
  "a shorthand names a function declaration, at the top level and in its own block",
  async () =>
    agrees(`function outer() { return 1; }
var first = { outer };
var out = "" + first.outer() + (first.outer === outer);
{
  var copy = { inner };
  out += "|" + copy.inner() + (copy.inner === inner);
  ({ inner } = { inner: 9 });
  out += "|" + inner;
  function inner() { return 2; }
}`),
  SLOW,
);
