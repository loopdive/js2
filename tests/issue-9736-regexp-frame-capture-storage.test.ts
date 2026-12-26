// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { laneOptions } from "./helpers/backend-parity.js";

// Construct at run time to exercise the VM even for patterns with a direct literal matcher.
const body = String.raw`
var out = "";
function check(pattern, text) {
  var m = new RegExp(pattern).exec(text);
  if (!m) { out += "-;"; return; }
  out += m.index + ":";
  for (var i = 0; i < m.length; i++) out += m[i] + "/";
  out += ";";
}
for (var round = 0; round < 3; round++) {
  check("a|b", "b");
  check("(?:a?)*b", "aaab");
  check("((a)|(ab))c", "abc");
  check("((a)|(ab))((c)|(cd))(e|ef)g", "abcdefg");
  check("(a|b)+b", "aab");
  check("((a)|(ab))c", "ac");
  check("((a)|(ab))c", "ax");
  check("((?=(a|ab)c)ab|a)c", "abc");
  check("((?!(a|ab)c)ab|a)b", "abc");
  check("((a)|(ab))c\\1", "abcab");
  check("(a+)(a)b", "a".repeat(145) + "b");
}
`;

describe("#9736 capture storage across backtracking and pooled stack reuse", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }
});
