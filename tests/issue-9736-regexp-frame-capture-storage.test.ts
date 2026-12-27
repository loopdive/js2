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
// after a run, then reuse the pool with a larger capture vector.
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
// #9813. Miss an inner choice with an older one pending, then roll back a capture.
check("^(?:a(?:[xz]q|b(c))X|abc)d$", "abcd", "g");
check("^(?:a(?:.q|b(c))X|abc)d$", "abcd", "g");
check("^(?:a(?:[^x]q|b(c))X|abc)d$", "abcd", "y");
check("(?<=(?:xa|b.))c", "b\nc", "g");
check("(?<=(?:xa|b.))c", "b\nc", "gs");
check("(?<=(?:x[ab]|b[^z]))c", "bac", "g");
check("^(?:[^a]|a)(?:.|$)", "a", "g");
check("^(?:[ab]+c|a+)$", "a".repeat(145), "g");
// #9901. Reopen a spilled run after a capture, then back up across its
// interior and its first position. Reuse those slots for shorter choices.
for (var round = 0; round < 2; round++) {
  check("^(a*)aaab$", "a".repeat(145) + "b", "g");
  check("^(a*)aaa$", "aaa", "g");
  check("^([ab]+)abb$", "aabb", "y");
  check("^([a-z]+)([^a-z]*)!$", "azAZ!", "y");
  check("^([^a-z]+)([a-z]*)$", "AZaz", "g");
  check("^(?:[^a-z]|[a-z])$", "", "g");
  check("^([abxz]+)[cz]$", "abxxzz", "y");
  check("^(.+)(a+)b$", "x\naaaab", "gs");
  check("^(?:(a+)c|(a+)(a))b$", "aaaab", "g");
  check("^(a*)(?:bb|aa)(a*)b$", "aaaaaab", "g");
  check("(?<=xa(a+))b", "xaaaab", "g");
  check("(?<=xaaa([ab]*))c", "xaaac", "g");
  // A two-unit loop grows the stack twice, then X fails. The copied
  // run must reopen and leave two a's for the other branch.
  check("^(a*)(?:(?:bb)+X|aab+)$", "aaaa" + "b".repeat(300), "g");
  check("^(?:a+|b)+c$", "aab".repeat(90) + "c", "g");
  check("^(?:a?|b)*aab$", "aaab", "g");
}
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

it.each<[string, string, string, number?]>([
  ["#9901 direct loop", String.raw`^^(?=a)a+(?:\B){181}b`, "a"],
  ["#9901 loop with jump", String.raw`(?=a)[ab]*(?:\B){193}b`, "a", 6804],
  ["#9793 SAVE and a failed CHAR", String.raw`^(?=a)(?:a(?:\B){179})*(b)`, "a"],
  ["#9813 SPLIT and a failed CHAR", String.raw`(?=a)(?:a(?:\B){178})*(?:bx|c)`, "a"],
  ["#9891 CLASS", String.raw`^(?=a)(?:[ab](?:\B){179})*(b)`, "a"],
  ["#9891 ANY", String.raw`^(?=a)(?:.(?:\B){179})*(b)`, "a"],
  ["#9891 failed CHAR", String.raw`^^(?=a)(?:a(?:\B){179})*(b)`, "z"],
  ["#9891 failed CLASS", String.raw`^^(?=a)(?:[ab](?:\B){179})*(b)`, "z"],
])("charges both steps at the limit for %s", (_, pattern, last, length = 7464) => {
  // For a run of n units, each interior exit runs k boundaries and fails on b.
  // Plus: 6 + 2n + (n-1)(k+1). Star: 6 + 3n + (n-1)(k+1).
  // SAVE: 3 setup + 7463 * 182 loop steps + 3 failed repeat + 7464 * 2 exits.
  // SPLIT: 2 setup + 7463 * 181 loop steps + 3 failed repeat + 7464 * 3 exits.
  // A final z fails CHAR or CLASS one step earlier. The extra anchor compensates.
  // Each costs exactly 1,000,000 + 50 * length steps. Another ^ adds one.
  // The lookahead excludes linear retry. The test VM traps at the cap.
  const programs = nativeRegExpSearches([pattern, "^" + pattern].map((pattern) => ({ pattern, flags: "" })));
  const text = "a".repeat(length - 1) + last;
  expect(programs.map((program) => program.search("interpreter", { text, sticky: true }))).toEqual([
    "no match",
    "unreachable",
  ]);
});
