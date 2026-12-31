// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7132 — a script's `var` holds values of different types one after the other.
import { describe, expect, it } from "vitest";
import { scriptLines } from "./helpers/script-lines.js";

const CALLEE = `/** @returns {number} */ function subject() { return 0; }
subject.give = function (fn) { fn(5, "s"); };
`;

describe("#7132 a script's var with values of different types", () => {
  it("written by functions and by the script itself", async () => {
    expect(
      await scriptLines(`${CALLEE}var got = 0;
        subject.give(function (n) { got = n; });
        LOG(got === 5);
        var tag = "";
        subject.give(function (n, s) { tag = s; });
        LOG(tag);
        var x = 0;
        x = "s";
        LOG(x);
        function f(n) { got = n; }
        f("q");
        LOG(got);`),
    ).toEqual(["true", "s", "s", "q"]);
  });

  it("read and written by eval", async () => {
    expect(
      await scriptLines(`var got = 0;
        got = "s";
        LOG(eval("got"));
        eval("got = 'w'");
        LOG(got);`),
    ).toEqual(["s", "w"]);
  });
});
