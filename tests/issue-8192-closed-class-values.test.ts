// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("creates fresh nested class defaults and respects a supplied constructor", async () => {
  await agreesWithNode(
    `
class Factory {
  make({ C = class { m(x) { return x; } } }) { return C; }
}
var f = new Factory();
var a = f.make({}), b = f.make({});
var out = a.name + "|" + (a !== b) + "|" + (a.prototype !== b.prototype) +
  "|" + (a.prototype.m !== b.prototype.m) + "|" + new a().m(7) + "|" + (f.make({ C: b }) === b);
`,
    true,
    runnerOptions(),
  );
}, 180000);

it("preserves explicit class names and static name overrides", async () => {
  await agreesWithNode(
    `
class Factory {
  static make([a = class {}, b = class Named {}, c = class { static name() { return 7; } }]) {
    return a.name + "|" + b.name + "|" + c.name();
  }
}
var out = Factory.make([]);
`,
    true,
    runnerOptions(),
  );
}, 180000);

it.each(["class { m() { return x; } }", "class { m(y = x) {} }", "class { [x]() {} }", "class extends x {}"])(
  "declines nested classes that may need the enclosing activation (%s)",
  async (expr) => {
    expect(await refusal("function make(x) { return " + expr + "; } var C = make(1);", runnerOptions())).toContain(
      "defined inside a function or class",
    );
  },
  180000,
);

it("refuses a closure-owned member before looking up its terminal signature", async () => {
  const source = "var make = ({C = class { static name() {} }}) => C; var value = make({});";
  expect(await refusal(source, runnerOptions())).toContain("defined inside a function or class");
}, 180000);
