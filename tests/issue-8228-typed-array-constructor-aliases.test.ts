// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("constructs through a conditional local TypedArray alias with an array argument", async () => {
  await agreesWithNode(
    `var run = function (TA) {
  var C = TA === Int8Array ? Int16Array : Int8Array;
  var a = new C([257, -1]);
  return [a.constructor === C, a.length, a[0], a[1]].join("|");
};
var out = run(Int8Array) + ":" + run(Int16Array);`,
    true,
    runnerOptions(),
  );
}, 180000);
