// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";
import { laneOptions } from "./helpers/backend-parity.js";

// Build each pattern at run time so even simple alternatives reach the VM.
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
// Retry a compressed run from both ends, with and without a capture save.
check("^([ab]+)bY$", "a".repeat(145) + "bY", "y");
check("^.*aX$", "abcaaX", "y");
check("(?<=ba([ab]+))Y", "bbbabbY", "g");
check("^((?:.|[ab])+?)bY$", "aaabXabY", "y");
check("(?:a|z)+?b", "xaaabzaab", "g");
check("(?:.|z)+?(b)", "a\nabxb", "sy");
check("^(?:[^x]|z)+?b", "aaaa", "y");
// The first b is a possible exit, but Y fails. Recover the second arm
// from inside the long run, then from its first position in each direction.
check("^(?:a|aaabX)+?bY$", "a".repeat(145) + "bXabY", "y");
check("^(?:[ab]|aaabX)+?(b)Y$", "aaabXabY", "g");
check("(?<=Y(b)(?:[ab]|Xbaaa)+?)Z", "YbaXbaaaZ", "g");
check("(?<=Y(b)(?:[ab]|Xbaaa)+?)Z", "XbaXbaaaZ", "g");
check("^(?:.|a\n)+?(b)Y$", "aabXa\nabY", "y");
// Fall back to the older outer choice without the failed exit's capture.
check("^(?:(?:[ab]|aaabX)+?(b)Y|(a+)bX)$", "aaabX", "g");
`;

describe("#10038 literal exits from RegExp runs", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("uses slice-relative positions and respects both ends of the slice", () => {
    const [forward, reverse] = nativeRegExpSearches([
      { pattern: "^(?:[ab]|aaabX)+?(b)Y$", flags: "" },
      { pattern: "(?<=Y(b)(?:[ab]|Xbaaa)+?)Z", flags: "" },
    ]);
    const left = { text: "!aaabXabY?", offset: 1, behind: 1 };
    const right = { text: "!YbaXbaaaZ?", offset: 1, behind: 1 };
    expect(forward!.search("interpreter", left)).toEqual([0, 8, 6, 7]);
    expect(forward!.search("interpreter", { ...left, behind: 2 })).toBe("no match");
    expect(reverse!.search("interpreter", right)).toEqual([8, 9, 1, 2]);
    expect(reverse!.search("interpreter", { ...right, offset: 2 })).toBe("no match");
  });

  // At n = 12,822 the budget is 1,641,100. The lookahead excludes
  // linear retry. One more anchor must trap in each case.
  it.each([
    // Scan: 6 + anchors + n * (5 or 6) + (n-1) * (k+1).
    // Only the n-1 interior positions pass the k boundary checks.
    String.raw`^(?=a)(?:a|(?:\B){122}x)+?b`,
    String.raw`(?=a)(?:a|(?:\B){121}x)+?(b)`,
    // Retry: the first alternative spends most of the budget before
    // the second restores the range with a CHAR or SAVE CHAR exit.
    // 7 + anchors + (n-1) * (k+3) + n + n * (2 + exit cost).
    String.raw`^(?=a)(?:(?:a(?:\B){121})*z|a+b)`,
    String.raw`(?=a)(?:(?:a(?:\B){120})*z|a+(b))`,
  ])("charges the exact step budget for %s", (pattern) => {
    const programs = nativeRegExpSearches([pattern, "^" + pattern].map((pattern) => ({ pattern, flags: "" })));
    const text = "a".repeat(12822);
    expect(programs.map((program) => program.search("interpreter", { text, sticky: true }))).toEqual([
      "no match",
      "unreachable",
    ]);
  });
});
