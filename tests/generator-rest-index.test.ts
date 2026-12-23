// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("collects rest elements after a suspended target and closes on early return", async () => {
  await agreesWithNode(
    `
var closeCount = 0, reads = 0;
var source = {};
source[Symbol.iterator] = function () {
  var n = 0;
  return {
    next: function () { reads++; return { value: ++n, done: n > 3 }; },
    return: function () { closeCount++; return {}; }
  };
};
var target = {};
function* collect() {
  [, ...target[yield 7]] = source;
}
var a = collect();
var out = "" + a.next().value + "|" + reads;
out += "|" + a.return(9).value + "|" + closeCount + "|" + reads;
var b = collect();
b.next();
out += "|" + b.next("items").done + "|" + target.items.length;
out += "|" + target.items[0] + "|" + target.items[1] + "|" + reads + "|" + closeCount;
`,
    true,
    runnerOptions(),
  );
}, 180000);
