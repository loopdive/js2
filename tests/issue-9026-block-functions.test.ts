// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9026 — on the standalone Prepared path the block binding of a function that a block of a script declares is a cell of
// the block, new at each entry, as in function code. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  [
    "a block function of a loop body is new in each iteration",
    `var made = [], seen = [], last;
for (let i of [1, 2]) {
  function own() { return i + (typeof own)[0]; }
  function called() { return own(); }
  made.push(() => own(), called);
}
for (var n = 0; n < 2; n++) { function counted() { return counted.n; } counted.n = n; seen.push(counted); }
while (last === undefined) { function rebound() { rebound = 7; } rebound(); last = rebound; }
var out = [made.map((f) => f()), own(), seen.map((f) => f()), counted === seen[1], last, typeof rebound].join();`,
  ],
  [
    "a generator or async function of a block has no var binding",
    `var out = [typeof g, typeof a, typeof s];
{ function* g() { yield 1; yield 2; } out.push(...g()); }
{ async function a() {} async function* s() {} out.push(typeof a().then, typeof s().next); }
{ function* Map() { yield 3; } out.push(...Map()); }
var each = [];
for (let i of [4, 5]) { function* g() { yield i; } each.push(() => [...g()]); }
switch (1) { case 0: function* sw() { yield 6; } case 1: out.push(...sw()); }
out = [...out, each.map((f) => f()), typeof g, typeof a, typeof s, typeof sw, new Map([[1, 2]]).size].join();`,
  ],
  [
    "a block function inside a block that declares its name lexically has no var binding",
    `var out = [];
{ function* f() { yield 1; } { function f() { return 2; } out.push(f()); } out.push(...f()); }
{ { async function h() {} { function h() { return 3; } out.push(h()); } } }
for (var v of [1]); { function v() { return 4; } }
{ let g = 3; { function g() {} } out.push(g); }
out = [...out, typeof f, typeof g, typeof h, v()].join();`,
  ],
])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 240_000);

it(
  "strict code of a script keeps a loop's block functions in their block",
  () =>
    agreesWithNode(
      `"use strict"; var made = [];
for (let i of [1, 2]) { function g() { return i; } made.push(() => g()); }
var out = [made.map((f) => f()), typeof g].join();`,
      true,
      runnerOptions(),
    ),
  240_000,
);
