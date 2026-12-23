// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

it.each([
  "var before = f(), f, last = 9; function f(){return 4;} var out = [before,f(),last].join('|');",
  "function f(){ return 2; } var g = f; var f; var f; var out = [f === g, g()].join('|');",
  "var f; function f(){return 3;} var first = f(); f = function(){return 8;}; var f; var out = [first, f()].join('|');",
])(
  "keeps the hoisted function binding for a bare var in %s",
  async (source) => {
    await agreesWithNode(source, true);
  },
  180000,
);

// (#8300) A later initializer stores into the shared binding when its statement runs.
it("does not discard a later initializer on a shared binding", async () => {
  await agreesWithNode("var f; function f(){ return 1; } var a = f(); var f = 2; var out = [a, f].join('|');", true);
}, 180000);
