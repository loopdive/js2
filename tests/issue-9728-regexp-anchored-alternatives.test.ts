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
// #9767 A literal with a lookbehind and a runtime-compiled counterpart.
check(/x|(?<!b)()(c)|d/g, "bcbc--c", 0);
// Force bytecode even for alternatives that have a direct literal matcher.
function alternatives(pattern, text, flags, start) {
  check(new RegExp(pattern, flags), text, start);
}
alternatives("x|(y)|z", "----z", "g", 1);
alternatives("[!_?]|&(?!b)", "-----&b_?", "g", 2);
alternatives("x|(?<!b)()(c)|d", "bcbc--c", "g", 0);
alternatives("x|(?=b)b|y", "aaab", "y", 1);
alternatives("x|(?=b)b|y", "aaab", "y", 3);
alternatives("x|[abc]", "----b", "g", 0);
alternatives("x|[^xy]", "yyy!", "g", 0);
alternatives("x|a?", "bbb", "g", 1);
alternatives("x|$", "bbb", "g", 3);
alternatives("x|y", "aaY", "gi", 0);
alternatives("x|a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p|q|r|s|!", "--!", "g", 0);
// Same low five bits, including bit 31. The VM must still compare the full unit.
alternatives("A|_", "a?--_", "g", 0);
alternatives("x|雪", "aa雪", "g", 0);
// #9790 Forward assertions retain their low flag bits. A hit always retries the full body.
alternatives("(?=ab|[c-e]x|_)..", "a!dx", "g", 0);
alternatives("(?=ab|[c-e]x|_)..", "ab", "y", 0);
alternatives("(?=ab|[c-e]x|_)..", "_!", "g", 0);
alternatives("(?=b|_|z).", "?b", "g", 0);
alternatives("(?!b|_|z).", "bzq", "g", 0);
alternatives("(?=x|y)(?!y|z).", "yx", "g", 0);
alternatives("(?=x|y).(?<=x|y)", "xy", "y", 0);
alternatives("(?=\\b_|x|$)", "a_ _", "g", 0);
alternatives("(?=z|$)", "abc", "g", 0);
alternatives("(?=z|$)", "abc", "y", 3);
alternatives("(?=z|$)", "a\nb", "gm", 0);
alternatives("(?<=x|y)z", "yz", "g", 0);
alternatives("(?=x|[^z])a", "ba", "g", 0);
alternatives("(?=x|a?)b", "bb", "g", 0);
alternatives("(?=x|([c-e]))\\1", "ed", "g", 0);
alternatives("(?=x|[C-E])d", "d", "gi", 0);
// A range can wrap past residue 31. Thirty-two or more units abandon the filter.
alternatives("x|[<-D]", "zzzA", "g", 1);
alternatives("(?=[<-D]|x).", "zzD", "g", 1);
alternatives("(?=[!-@]|x).", "zz;", "g", 1);
alternatives("x|[!-A]", "zz?", "g", 0);
`;

describe("#9728 #9767 start positions of alternatives", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }
});
