// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8633) A number that goes through an object literal and back into its own slot stays a number. In TypeScript the
// annotated result shows it: a dynamic value in the slot aborts the function.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

afterEach(() => vi.unstubAllEnvs());

it(
  "widens every local of the cycle that some store gives another value",
  async () =>
    agreesWithNode(
      `function kind(v) { return typeof v + v; }
function id(v) { return v; }
function late(v) { let a = 0, b = 0, c = 0;
  for (let i = 0; i < 4; i++) { const o = { x: b }, q = { y: c }; a = o.x; b = q.y; c = v; } return kind(a) + kind(b); }
function written(v) { let x = 0;
  for (let i = 0; i < 3; i++) { const o = { x: x + 1 }; if (i === 2) o.x = v; x = o.x; } return kind(x); }
function called(v) { let x = 0;
  for (let i = 0; i < 3; i++) { const o = { x: id(x) }; x = o.x; x = id(v); } return kind(x); }
function initial(v) { let x = 0;
  for (let i = 0; i < 3; i++) { const o = { x: x }; let y = o.x; x = y; if (i) y = v; if (i === 2) x = y; } return kind(x); }
function unset() { let x = 0, u; for (let i = 0; i < 3; i++) { const o = { x: i === 2 ? u : x }; x = o.x; } return kind(x); }
function concat(v) { let x = 0; for (let i = 0; i < 3; i++) { const o = { x: x + v }; x = o.x; } return kind(x); }
function nested(n, v) { let x = 1; const o = { x: n > 0 ? nested(n - 1, v) : v }; x = o.x; return x; }
var out = [late("s"), late(1), written("s"), written(1), called("s"), called(1), initial("s"), initial(1), unset(),
  concat("s"), concat(1), kind(nested(3, "s")), kind(nested(3, 1))].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);
