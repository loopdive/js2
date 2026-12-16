// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("dispatches a dynamic Number once and preserves strict case matching and fallthrough", async () => {
  await agreesWithNode(
    `var reads = 0;
    function observe(x) { reads++; return x; }
    function choose(x) {
      var score = 0;
      switch (observe(x)) {
        default: return 4;
        case -1: return 7;
        case 0: score = 10;
        case 1: return score + 11;
        case 1: return 99;
        case 3: return 31;
      }
    }
    var obj = { valueOf: function() { throw "unexpected coercion"; } };
    var out = [choose(-0), choose(1), choose(-1), choose(3), choose(2), choose(0.5),
      choose(NaN), choose(Infinity), choose(true), choose("1"), choose(obj), reads].join(",");`,
    true,
    runnerOptions(),
  );
});

it("keeps the no-match key distinct at either signed 32-bit limit", async () => {
  await agreesWithNode(
    `function low(x) { switch (x) { case -2147483648: return "a"; case -2147483647: return "b"; } return "_"; }
    function high(x) { switch (x) { case 2147483647: return "c"; case 2147483646: return "d"; } return "_"; }
    var out = low(-2147483648) + low(-2147483647) + low(-2147483649) + low(0)
      + high(2147483647) + high(2147483646) + high(2147483648) + high(2147483646.5);`,
    true,
    runnerOptions(),
  );
});
