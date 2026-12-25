// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9097) String.prototype.localeCompare, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`, ["wasmgc", "linear"]));
};

describe("#9097 String.prototype.localeCompare", () => {
  agree({
    "orders letters, cases, digits and punctuation as the root collation": `
      var words = ["a", "A", "b", "B", "ab", "aB", "Ab", "a b", "a-b", "a_b", "", "1", "10", "2", "\u672a", "\u672aa", "Z", "~"];
      var signs = words.map(function (left) {
        return words.map(function (right) { var n = left.localeCompare(right); return n < 0 ? "-" : n > 0 ? "+" : "0"; }).join("");
      });
      print(signs.join(" "));`,
    "converts its receiver and its argument": `
      var o = { toString: function () { return "a"; }, localeCompare: String.prototype.localeCompare };
      print([o.localeCompare("a"), "a".localeCompare(new String("b")), "undefined".localeCompare(), "a".localeCompare("b", undefined)].join());
      try { String.prototype.localeCompare.call(null, "a"); } catch (e) { print(e instanceof TypeError); }`,
  });
});
