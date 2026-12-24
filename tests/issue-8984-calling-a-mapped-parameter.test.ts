// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8984 — a sloppy function that passes its arguments object on keeps its parameters in that object (§10.4.4). Such a
// parameter holds a dynamic value like any other, so the function can call it.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const FUNCTIONS = "var inc = function (x) { return x + 1; }, dec = function (x) { return x - 1; };";

it.each([
  ["a call", `(function (g) { [...arguments]; return g(1); })(inc)`],
  ["a call after a write through the object", `(function (g) { arguments[0] = dec; return g(1); })(inc)`],
  ["a call after a write to it", `(function (g) { g = dec; return g(1) + arguments[0](1); })(inc)`],
  ["a call whose arguments write it", `(function (g) { [...arguments]; return g(g = dec) + "" + g(1); })(String)`],
  [
    "a call in a nested function",
    `(function (g) { [...arguments]; return [1, 2].map(function (x) { return g(x); }).join(); })(inc)`,
  ],
  ["an optional call", `(function (g, h) { [...arguments]; return [g?.(1), h?.(1)].join(); })(inc)`],
  [
    "a call with a spread",
    `(function (g) { [...arguments]; return g(...[1, 2]); })(function () { return arguments.length; })`,
  ],
  ["a construction", `(function (g) { [...arguments]; return new g(1).x; })(function (x) { this.x = x; })`],
  [
    "a call of no function",
    `(function (g) { [...arguments]; try { g(); } catch (e) { return e instanceof TypeError; } })(1)`,
  ],
])("%s of a mapped parameter agrees with node", (_, expression) =>
  agreesWithNode(`${FUNCTIONS}\nvar out = String(${expression});`),
);
