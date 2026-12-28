// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";

const body = String.raw`
var out = "";
function check(re, text) {
  var m = re.exec(text);
  out += (m ? m.index + ":" + m[0] + ":" + m[1] + ":" + m[2] : "-") + ";";
}
check(/(?=[1-3])./, "04a2");
check(/(?<![a-c])b/, "abb4b");
check(/(?<=[^b])b/, "bbxb");
check(/(?![^a-z])$/, "1");
check(/(?=.)[^a]/, "\na!");
check(/(?<=.)x/s, "\nx");
check(/(?<!.)x/, "\nx");
check(/.(?!.)/s, "a\n");
check(/(?=[a-z](b)).\1/, "cab");
check(/(?<=(a)[bc])d/, "zbdacd");
check(/(a)(?![0-9](c))./, "a2ca1a");
check(/([ab](?=.)c|ab)/, "ab");
check(/(?<=(?=[bc])[bc])d/, "bd");
check(/(?=(?<=.)[bc])c/, "bc");
check(/(?=[😀])(.)(.)/u, "😀x");
function dynamic(atom) {
  check(new RegExp("(?=" + atom + ")."), "01a");
  check(new RegExp("(?<!" + atom + ")a"), "1a0a");
}
dynamic("[1-3]");
dynamic("[^0-9a-z]");
dynamic(".");
// An end position is still a valid match when any branch is nullable.
function search(pattern, subject) {
  var re = new RegExp(pattern, "g");
  check(re, subject);
  out += re.lastIndex + ";";
}
search("[a-z]+|[0-9]", "----");
search("[a-z]+|[0-9]", "");
search("[a-z]+|$", "----");
search("(?=[abc])[a-c]|(?<![abc])$", "----");
search("x|y|z", "z");
`;

describe("#10355 single-unit lookaround", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("respects the end of the searched slice with and without a start mask", () => {
    const slice = { text: "axya", offset: 1, behind: 1 };
    const patterns = ["a|b", "[ab]|c", "a|$", "a|(?<![ab])$", "a|b|y"];
    const results = nativeRegExpSearches(patterns.map((pattern) => ({ pattern, flags: "" })));
    expect(results.map((p) => p.search("interpreter", slice))).toEqual([
      "no match",
      "no match",
      [2, 2],
      [2, 2],
      [1, 2],
    ]);
  });

  it("does not feed the out-of-slice sentinel to dot or a negated class", () => {
    const slice = { text: "abc", offset: 1, behind: 1 };
    const patterns = ["(?<=[^b])b", "b(?=[^b])", "(?<![^b])b(?![^b])", "(?<=.)b", "b(?=.)", "(?<!.)b(?!.)"];
    const results = nativeRegExpSearches(patterns.map((pattern) => ({ pattern, flags: "s" })));
    expect(results.map((p) => p.search("interpreter", slice))).toEqual([
      "no match",
      "no match",
      [0, 1],
      "no match",
      "no match",
      [0, 1],
    ]);
  });
});
