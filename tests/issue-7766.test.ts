// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("dispatches the loaded method when an argument replaces it with a different-arity method", async () => {
  await agreesWithNode(
    `var o = { n: 2, m: function () { return this.n; } };
     function change() { o.m = function (x) { return this.n + x; }; return 5; }
     var out = String(o.m(change())) + ":" + String(o.m(5));`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 120_000);
