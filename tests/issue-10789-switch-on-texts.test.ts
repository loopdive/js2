// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10789) A `switch` on texts selects by length and by one character. Each program runs compiled and in Node. */
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

/** The value as it is, cut out of a longer text, and put together of its characters. */
const EACH_FORM = `function forms(s) { var rope = ""; for (var i = 0; i < s.length; i++) rope += s[i];
  return [s, ("<" + s + ">").slice(1, 1 + s.length), rope]; }`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "texts that share lengths and characters": `${EACH_FORM}
    function f(s) { switch (s) { case "": return 0; case "abc": return 1; case "abd": return 2; case "xbc": return 3;
      case "a": return 4; case "ab": return 5; case "ba": return 6; default: return 7; } }
    ["", "abc", "abd", "xbc", "a", "ab", "ba", "abe", "xbd", "b", "abcd"].forEach(function (s) { print(forms(s).map(f).join()); });`,
  "units outside ASCII": `${EACH_FORM}
    function f(s) { switch (s) { case "\\ud83d\\ude00": return 1; case "\\ud83d\\ude01": return 2; case "\\ud83dx": return 3;
      case "\\uffff\\0": return 4; case "\\0\\uffff": return 5; default: return 6; } }
    ["\\ud83d\\ude00", "\\ud83d\\ude01", "\\ud83dx", "\\uffff\\0", "\\0\\uffff", "\\ud83dy", "\\0\\0"].forEach(function (s) {
      print(forms(s).map(f).join()); });`,
  "the same text twice, falling through, default in the middle": `
    function f(s) { var r = ""; switch (s) { case "aa": r += 1; case "bb": r += 2; break; default: r += 3; case "aa": r += 4;
      case "cc": r += 5; break; case "dd": r += 6; } return r; }
    print(["aa", "bb", "cc", "dd", "ee", ""].map(f).join());`,
  "a switch in a switch, in a generator and across await": `
    function f(a, b) { switch (a) { case "one": switch (b) { case "two": return 12; case "six": return 16; case "ten": return 110; } return 1;
      case "two": return 2; case "six": return 6; } return 0; }
    print(["one", "two", "six", "ten"].map(function (a) { return f(a, "six") + ":" + f(a, "xix"); }).join());
    function* g(list) { for (var s of list) switch (s) { case "one": yield 1; case "two": yield 2; break; case "six": yield yield 6; } }
    print([...g(["one", "six", "two", "sax"])].join());
    async function h(s) { switch (await s) { case "one": await 0; return s + 1; case "two": return 2; case "six": return 6; } }
    Promise.all([h("one"), h("six"), h("sex"), h(1)]).then(function (all) { print(all.join()); });`,
  "values that are no strings": `
    function f(v) { switch (v) { case "1": return "one"; case "2": return "two"; case "3": return "three"; case "null": return "null";
      case "undefined": return "undefined"; default: return "none"; } }
    print([1, "1", null, undefined, "null", "undefined", new String("1"), ["1"], { toString: function () { throw 1; } },
      Symbol.iterator, NaN, true].map(f).join());`,
};

describe("a switch on texts", () => {
  for (const [name, program] of Object.entries(PROGRAMS))
    it(name, () => printsAsNode(`${program} print("end");`, ["wasmgc", "linear"]), 60_000);

  it("reads one character where three texts have the same length", async () => {
    const program = `function pick(s) { switch (s) { case "one": return 1; case "two": return 2; case "six": return 6; } return 0; }
      var sum = 0; for (var i = 0; i < 9; i++) sum += pick("onetwosix".slice(i, i + 3)); if (sum !== 9) throw sum;`;
    const result = await compileAfterRpc(program, { ...runnerOptions(), emitWat: true });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    // The length, one jump by the first character, and one more by the clause.
    expect(watFunction(result.wat!, "pick").match(/br_table/g)).toHaveLength(2);
  }, 60_000);
});
