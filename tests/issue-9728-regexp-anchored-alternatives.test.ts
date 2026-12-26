// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { laneOptions } from "./helpers/backend-parity.js";

const body = String.raw`
var out = "";
function check(re, text, start) {
  re.lastIndex = start;
  var m = re.exec(text);
  out += (m ? m.index + ":" + m[0] + ":" + m[1] + ":" + m[2] : "-") + "/" + re.lastIndex + ";";
}
check(/^a|^b|^c/, "xc", 0);
check(/^a|^b|^c/, "c", 0);
check(/(^a(b)|^ab|^a)/, "ab", 0);
check(/^x|^/, "abc", 0);
check(/^a|^b/g, "ab", 1);
check(/^x|^y|z/g, "xyz", 1);
check(/^x|y|^z/, "ay", 0);
check(/x|^y/, "ax", 0);
check(/^a|^b/m, "x\nb", 0);
check(/^x|b/y, "aab", 1);
check(/^x|b/y, "aab", 2);
check(/a?b/, "xb", 0);
check(/x*|^b/, "", 0);
function dynamic(part) {
  check(new RegExp("^a|^b|" + part, "g"), "xc", 0);
  check(new RegExp("^a|^b|" + part, "g"), "ac", 0);
  check(new RegExp("^a|^b|" + part, "m"), "x\nb", 0);
}
dynamic("^c");
dynamic("c");
dynamic("^d|^e|^f|^g|^h|^i|^j|^k|^l|^m|^n|^o|^p|^q|c");
`;

describe("#9728 anchored alternatives", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }
});
