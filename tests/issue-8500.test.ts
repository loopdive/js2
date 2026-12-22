// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, undefined, freshRealmOut);

// Each program must make no array but split's: any other brings Array.prototype with it.
it.each([
  `var out = "a-b".split("-").join("+");`,
  `var out = "b,a".split(",").sort().map(function (x) { return x + 1; }).join();`,
  `function f(s) { return s.split(","); } var out = f("b,a").reverse() + "";`,
  `var out = "xax".split("a", { valueOf: function () { return 1; } }).join();`,
  `var n = 0; for (var x of "b,a".split(",")) n++; var out = n + "";`,
  `var out = "a1b2c".split(/[0-9]/).join();`,
])(
  "gives the answer of split the methods of an Array: %s",
  async (source) => {
    await agrees(source);
  },
  180000,
);
