// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

describe("#9126 Math.hypot", () => {
  it.each([
    [
      "zeros, and no argument, answer +0",
      `var out = [Math.hypot(), Math.hypot(-0), Math.hypot(0, -0)].map(function (v) { return 1 / v; }).join();`,
    ],
    [
      "an Infinity decides over a NaN",
      `var out = [Math.hypot(NaN), Math.hypot(0, NaN), Math.hypot(NaN, Infinity), Math.hypot(-Infinity, 1)].join();`,
    ],
    [
      "large and small squares neither overflow nor underflow",
      `var out = [Math.hypot(3, 4), Math.hypot(1, 2, 3, 4, 5), Math.hypot(1e200, 1e200), Math.hypot(1e-200, 1e-200),
         Math.hypot(5e-324, 5e-324)].join();`,
    ],
    [
      "the same rounding as V8's",
      `var out = 0; for (var i = 0; i < 300; i++) out += Math.hypot(i * 0.1, i / 7, 1 / (i + 3), i * i); out = "" + out;`,
    ],
    [
      "through its value, a spread, and apply",
      `var h = Math.hypot, out = [h(6, 8), h(...[1, 2, 2]), h.apply(null, ["3", [4]]), [3, 4].map(h).join()].join();`,
    ],
    [
      "every argument is converted before any is looked at",
      `var log = "", out; try { Math.hypot(NaN, { valueOf() { log += "a"; return 1; } }, Symbol(), { valueOf() { log += "b"; } }); }
       catch (e) { out = log + (e instanceof TypeError); }`,
    ],
  ])("%s", { timeout: 120_000 }, (_name, source) => agreesWithNode(source, true, runnerOptions()));
});
