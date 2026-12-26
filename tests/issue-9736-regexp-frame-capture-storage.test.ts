// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";
import { laneOptions } from "./helpers/backend-parity.js";

// Construct at run time to exercise the VM even for patterns with a direct literal matcher.
const body = String.raw`
var out = "";
function check(pattern, text, flags) {
  var re = new RegExp(pattern, flags);
  var m = re.exec(text);
  out += re.lastIndex + ":";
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
// #9745 Resume the newest choice with its original index, then try older frames.
check("abc|ab", "xxab", "g");
check("a(?:bc|b)d|ab", "ab", "g");
check("(?:(a)b|a)c", "ac", "g");
check("((a)|(b))+bc", "aabc", "g");
check("(?:(?=(a))ab|a)c", "ac", "g");
check("(?<=xa|ba)c", "bac", "g");
check("(?!(?:abc|ab))a|b", "ab", "g");
check("(a)(?:\\1x|a)", "aa", "g");
check("(?:a?)*ab", "aab", "g");
check("(?:.x|.)b", "😀b", "gu");
check("a*ab", "a".repeat(145) + "b", "g");
check("a*ab", "a".repeat(145) + "c", "y");
// #9793 Pop a newer choice before modifying an older one's live captures.
check("^(?:a(?:x|(b))c|ab)d", "abd", "g");
check("^(?:a(?:x|(?=(b)))bc|ab)d", "abd", "g");
check("^(?:a(?:x|(b))c|ab)\\1d", "abd", "g");
check("^(?:(a)|(b))+ac", "abac", "g");
check("^(?:(a?)|b)*ac", "abac", "g");
check("(?<=(ab)c|(?:x|b)(c))d", "bcd", "g");
// The first exit writes a capture then fails. Resume from an unsaved slot
// after stack growth, then reuse the pool with a larger capture vector.
check("^(a+)(a+)b$", "a".repeat(145) + "b", "y");
check("^(a+)(a)(a)(a)(a)(a)b$", "a".repeat(145) + "b", "y");
check("^(a+)b|^(a+)$", "a".repeat(145), "g");
check("(?<=x(a+))b|b", "yaab", "g");
check("(?<=x(a+))b|b", "xaab", "g");
// #9891 The first arm consumes a unit, then fails. Backtracking needs
// the position before that unit. An immediate miss must keep older choices.
check("^(?:[ab]x|a)(b)$", "ab", "y");
check("^(?:.x|a)(b)$", "ab", "g");
check("^(?:a(?:[bc]|.)d|a)$", "a", "y");
check("^(?:a(?:[^x]|.)d|a)(x)$", "ax", "g");
check("^(?:a(?:[bc]|.)d|a)(.)$", "a\n", "s");
check("^(?:.(b)|\n(b))$", "\nb", "y");
check("^(?:.(b)|\n(b))$", "\nb", "sy");
check("(?<=(a)(?:x[ab]|b))c", "abc", "g");
check("(?<=(a)(?:x.|b))c", "abc", "g");
check("^(?:[ab]?)*?b$", "ab", "g");
check("^(?:[ab]+)(b)$", "a".repeat(145) + "b", "y");
// #9785 A read-only body may backtrack without copying any surrounding capture.
check("^(a)(?=b(?:d|c)|bb)(b)c\\1", "abca", "g");
check("^(a)(?!b(?:d|e)|bb)(b)c\\1", "abca", "g");
check("(a)(?<=b(?:b|c)a)(b)\\1", "bcaba", "g");
check("(a)(?<!b(?:b|c)a)(b)\\1", "bdaba", "g");
check("(a)(?:(?=b(?:d|c))x|bc)\\1", "abca", "g");
check("(a)(?:(?!b(?:d|c))x|bc)\\1", "abca", "g");
// The remaining cases require live captures, progress slots or a nested assertion.
check("^(a)(?!(b)x)bc\\1", "abca", "g");
check("^(a)(?=(b|c))b\\2\\1", "abba", "g");
check("(a)(?:(?!(b|c))x|bc)\\1", "abca", "g");
check("(a)(?=(?:b?)*c)bc\\1", "abca", "g");
check("(a)(?=(?=(b|c)))b\\2\\1", "abba", "g");
`;

describe("#9736 #9745 capture storage across pending alternatives and pooled stack reuse", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }
});

it.each(["a", "[ab]", "."])("#9793 #9891 charges the split, %s and the failed capture at the step limit", (unit) => {
  // 3 setup + 7463 * 182 loop steps + 3 failed repeat + 7464 * 2
  // exits = 1,373,200 steps, exactly the budget. A second ^ adds one.
  // The lookahead excludes linear retry. The test VM traps at the cap.
  const pattern = String.raw`^(?=a)(?:${unit}(?:\B){179})*(b)`;
  const texts = ["a".repeat(7464)];
  // With a final z, CHAR or CLASS fails one step earlier than the
  // boundary assertion. One extra anchor brings it back to the cap.
  if (unit !== ".") texts.push("a".repeat(7463) + "z");
  const programs = nativeRegExpSearches(["", "^", "^^"].map((prefix) => ({ pattern: prefix + pattern, flags: "" })));
  for (const [index, text] of texts.entries()) {
    const pair = programs.slice(index, index + 2);
    expect(pair.map((program) => program.search("interpreter", { text, sticky: true }))).toEqual([
      "no match",
      "unreachable",
    ]);
  }
});
