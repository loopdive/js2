// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9159) A program whose only number formatting is `toString` in another radix, once constants are folded.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

describe("#9159 toString(radix) alone", () => {
  it.each([
    ["a constant radix", "function f() { return new Number(255).toString(16); } var out = f();"],
    ["a radix in a variable", "function f() { var r = 2; return new Number(5).toString(r); } var out = f();"],
    ["in a generator", "function* g() { yield new Number(255).toString(16); } var it = g(), out = it.next().value;"],
    ["beside ToString", "function f(x) { return new Number(255).toString(16) + x; } var out = f(0.5);"],
  ])("%s", { timeout: 180_000 }, async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });
});
