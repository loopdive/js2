// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — a script's `var` that holds a boolean gives a boolean wherever it is read, and 0 or 1 to arithmetic.

import { describe, expect, it } from "vitest";
import { scriptLines } from "./helpers/script-lines.js";

describe("#7106 a var that holds a boolean", () => {
  it("is a boolean wherever it is read", async () => {
    expect(
      await scriptLines(`
        var x = true, no = false, executed = false, less = 1 < 2, a = 3, more = a > 2;
        executed = true;
        function read() { return no; }
        LOG([x, no, executed, less, more, read()].map(function (v) { return typeof v + " " + v; }).join());
        LOG(Object.is(x, true));
        LOG(\`\${x}\`);
        var { p } = { p: true };
        LOG(p === true);
        function write(b) { var o = { n: 1 }; o.n = b; return o.n; }
        LOG(write(true));
        function result() { return x; }
        LOG(result() === true);`),
    ).toEqual([
      "boolean true,boolean false,boolean true,boolean true,boolean true,boolean false",
      ...["true", "true", "true", "true", "true"],
    ]);
  });

  it("counts as 0 or 1 in arithmetic", async () => {
    expect(
      await scriptLines(`
        var flag = true;
        function add() { var o = { n: 1 }; o.n += flag; return o.n; }
        class C { n = 1; bump() { this.n += flag; return this.n; } }
        LOG(add());
        LOG(new C().bump());
        LOG(Number(flag) + " " + (flag + 2));`),
    ).toEqual(["2", "2", "1 3"]);
  });
});
