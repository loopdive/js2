// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("updates the original binding through parentheses and preserves prefix and postfix results", async () => {
  await agreesWithNode(
    `
    var y = "4";
    var before = ((y))++;
    var after = --(y);
    var out = typeof before + ":" + before + ":" + after + ":" + typeof y + ":" + y;
    function local() {
      var x = 5;
      var a = ++((x));
      var b = (x)--;
      return a + ":" + b + ":" + x;
    }
    out += "|" + local();
  `,
    true,
    runnerOptions(),
  );
}, 120000);
