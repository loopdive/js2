// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7330 — `+=` on a text appends the text of any value, and on a number adds.
import { describe, expect, it } from "vitest";
import { scriptLines } from "./helpers/script-lines.js";

describe("#7330 += on texts and numbers", () => {
  it("answers as in Node", async () => {
    expect(
      await scriptLines(`
        var out = "a", one = 1, s = "s", n = 1;
        out += one; out += "b"; out += s; out += 2;
        LOG(out);
        function set() { one = 3; }
        set(); out += one;
        LOG(out);
        function local(x) { var t = "a"; t += x; t += "b"; return t; }
        LOG(local(1));
        n += 2;
        LOG(n);`),
    ).toEqual(["a1bs2", "a1bs23", "a1b", "3"]);
  });
});
