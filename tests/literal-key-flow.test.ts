// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("keeps literal property names separate from variable reads in iterator results", async () => {
  await agreesWithNode(
    `var pending = { done: false, value: 3 };
var items = {};
items[Symbol.iterator] = function () {
  return { next: function () {
    var current = pending;
    pending = { done: true };
    return current;
  } };
};
var values = Array.from(items, function (x, i) { return x + i; });
var out = "" + values.length + ":" + values[0] + ":" + pending.done;`,
    true,
    runnerOptions(),
  );
}, 120000);

it("evaluates computed keys and property initializers in order and reads shorthand values", async () => {
  await agreesWithNode(
    `var done = 42, out = "";
var obj = { done: (out += "v", false), [(out += "k", "x")]: (out += "x", done) };
var other = { done };
out += ":" + obj.done + ":" + obj.x + ":" + other.done;`,
    true,
    runnerOptions(),
  );
}, 120000);
