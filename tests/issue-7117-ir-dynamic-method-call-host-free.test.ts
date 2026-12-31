// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7117 — a method call on a value of any type finds the method of a text, of an array or of the object itself.
import { describe, expect, it } from "vitest";
import { scriptLines } from "./helpers/script-lines.js";

describe("#7117 method calls on values of any type", () => {
  it("find the method the value has", async () => {
    expect(
      await scriptLines(`
        function t(x) { return x.toString(); }
        function u(s) { return s.toUpperCase(); }
        function k(list) { return list.indexOf(2); }
        function label(o) { return o.label(); }
        LOG(t([1, 2]) + " " + t({ toString: function () { return "obj"; } }));
        LOG(u("ab") + " " + u({ toUpperCase: function () { return "X"; } }));
        LOG(k([1, 2]) + " " + k({ indexOf: function () { return 7; } }));
        LOG(label({ label: function () { return "a"; } }) + label({ x: 1, label: function () { return "b"; } }));`),
    ).toEqual(["1,2 obj", "AB X", "1 7", "ab"]);
  });
});
