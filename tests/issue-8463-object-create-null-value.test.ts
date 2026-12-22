// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8463 — the result of a directly lowered `Object.create(null)` is an ordinary object of the Prepared path wherever it
// is used. The programs must not spell `constructor`, a computed member key other than a literal, or a pattern: each
// revokes the direct lowering (#3518), and the program would take the working route.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

it(
  "is read, written, enumerated, deleted from and refused by ToPrimitive in a function",
  async () =>
    agrees(`function f(n) { var o = Object.create(null); o.v = n; return o.v + 1; }
function g(n) {
  var o = Object.create(null), t = [];
  o.v = n; o["a b"] = 2; o.toString = undefined;
  for (var k in o) t.push(k);
  try { t.push("" + o); } catch (e) { t.push(e instanceof TypeError); }
  delete o.v;
  t.push("v" in o, o.hasOwnProperty === undefined, typeof o);
  return t.join("|");
}
var out = f(4) + "~" + g(1);`),
  SLOW,
);

it(
  "is a value of a top-level variable, an argument and a return value",
  async () =>
    agrees(`var m = Object.create(null); m.x = [1]; m.x.push(2);
function same(a) { return a; }
var out = m.x.length + "" + (m == null) + (Object.create(null) === m) + (same(m) === m);`),
  SLOW,
);
