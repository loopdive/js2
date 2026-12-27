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
check(/(?=b)b/, "ab");
check(/(?!b)./, "ba");
check(/(?<=a)b/, "ab");
check(/(?<!a)b/, "abb");
check(/(?<!a)b/, "b");
check(/a(?!b)/, "a");
check(/(?=\uFFFF)/, "");
check(/(?<=\uFFFF)b/, "\uFFFFb");
check(/(?=B)b/i, "b");
check(/(?=b(a))b\1/, "bbba");
check(/(a)(?!b(c))b/, "abcab");
check(/(?<=(a)b)c/, "xbcabc");
check(/(?<=(?=a)a)b/, "ab");
check(/a(?=(?<=a)b)/, "ab");
check(/(a(?=b)c|ab)/, "ab");
function dynamic(ch) {
  check(new RegExp("(?=" + ch + ")b"), "ab");
  check(new RegExp("(?<!" + ch + ")b"), "abb");
}
dynamic("a");
dynamic("b");
`;

describe("#9744 literal assertion direction and capture boundaries", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("uses the slice bounds even when adjacent storage would match", () => {
    const slice = { text: "abc", offset: 1, behind: 1 };
    const patterns = ["(?<=a)b", "b(?=c)", "(?<!a)(?=b)b(?!c)"];
    const results = nativeRegExpSearches(patterns.map((pattern) => ({ pattern, flags: "" })));
    expect(results.map((p) => p.search("interpreter", slice))).toEqual(["no match", "no match", [0, 1]]);
  });
});
