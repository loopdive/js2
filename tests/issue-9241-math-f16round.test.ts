// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

describe("Math.f16round", () => {
  it.each([
    [
      "ties to even among normal and subnormal values, and both ends of the range",
      `var out = [2049, 2051, 1.1, 0.1, 6.103515625e-5, 6.097555160522461e-5, 6.1005353927612305e-5,
         6.10053539276123e-5, 5.960464477539063e-8, 2.9802322387695312e-8, 2.980232238769532e-8, 8.940696716308594e-8,
         1.4901161193847656e-7, 5e-324, 65504, 65519.99999999999, 65520, 1e300, Infinity, NaN]
         .map(function (v) { return [Math.f16round(v), Math.f16round(-v)].join(); }).join(" ");`,
    ],
    [
      "keeps the sign of a zero",
      `var out = [0, -0, 1e-10, -1e-10].map(function (v) { return 1 / Math.f16round(v); }).join();`,
    ],
    [
      "every value halfway between two neighbours, and a little beside it",
      `var out = 0; for (var i = 0; i < 400; i++) for (var e = -26; e < 17; e += 7) {
         var v = (1024 + i + 0.5) * Math.pow(2, e - 10);
         out = (out * 31 + Math.f16round(v) * 16777216 + Math.f16round(v * (1 + 1e-15)) * 65536) % 1e9; }
       out = "" + out;`,
    ],
    [
      "called through its value, converts its argument, and is NaN without one",
      `var f = Math.f16round; var out = [f("1.1"), f(), f({ valueOf: function () { return 3.3; } }), f(null), f(1, 2)].join();`,
    ],
  ])("%s", { timeout: 60_000 }, (_name, source) => agreesWithNode(source, false, runnerOptions()));
});
