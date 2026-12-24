// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9013 — a module's `var undefined;` that nothing writes names the global's constant.
import { describe, expect, it } from "vitest";
import { modulesAgreeWithNode, modulesRefusal } from "./helpers/prepared-module-agreement.js";

describe("#9013 var undefined in a module", () => {
  it.each([
    [
      "is read as the global's",
      `var undefined; function f(x) { return x === undefined; } var out = [f(), f(null), typeof undefined, undefined].join();`,
    ],
    ["may follow its reads", `var o = {}; var out = String(o.a === undefined); var undefined;`],
    [
      "an inner one stays a binding of its own",
      `var undefined; function f(undefined) { return undefined; } var out = [f(1), undefined].join();`,
    ],
  ])("%s", (_, entry) => modulesAgreeWithNode({ "entry.mjs": entry }), 60_000);

  it.each([
    ["written", `var undefined; undefined = 1; var out = String(undefined);`],
    [
      "written in name only",
      `var undefined; function g() { var undefined = 2; return undefined; } var out = String(g());`,
    ],
  ])("one that is %s is still refused", async (_, entry) => {
    expect(await modulesRefusal({ "entry.mjs": entry })).toBeTruthy();
  });
});
