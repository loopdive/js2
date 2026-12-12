// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("formats numeric keys across the index pool and uint32 boundaries", async () => {
  const script = `
var values = [-0, 0, 1, 15, 16, 17, 2147483648, 4294967295, 4294967296,
              -1, 0.5, 15.5, 4294967295.5, 1e-7, 1e21, Infinity, -Infinity, NaN];
var out = "";
var keys = {};
for (var i = 0; i < values.length; i++) {
  var n = values[i];
  keys[n] = i;
  out += "|" + n + ":" + keys[String(n)];
}
`;
  await agreesWithNode(script, true, runnerOptions(), freshRealmOut);
}, 300_000);
