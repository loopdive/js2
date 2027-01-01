// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10813) The reference is asked before the units of two texts, and a `switch` on single characters compares no texts. */
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

const PROGRAMS: Readonly<Record<string, string>> = {
  "the same, a copy, a join, another text, another length": `
    var all = ["", "a", "ab", "ac", "abc", "\\ud83d\\ude00", "x".repeat(40), "x".repeat(39) + "y"];
    function forms(s) { var joined = ""; for (var i = 0; i < s.length; i++) joined += s[i]; return [s, ("<" + s + ">").slice(1, -1), joined]; }
    for (var a of all) for (var b of all) print(forms(a).map(function (x) { return forms(b).map(function (y) { return +(x === y); }).join(""); }).join());`,
  "a switch on single characters": `
    function f(s) { switch (s) { case "a": return 1; case "b": return 2; case "\\xe9": return 3; case "\\ud83d": return 4; case "": return 5;
      case "ab": return 6; default: return 7; } }
    ["a", "b", "\\xe9", "\\ud83d", "\\ude00", "", "ab", "ba", "c", "a\\0", 1, null].forEach(function (s) { print(f(s)); });
    print(f("cab".slice(1, 2)) + f("cab".charAt(2)) + f("\\ud83d\\ude00"[0]));`,
};

describe("the same text first", () => {
  for (const [name, program] of Object.entries(PROGRAMS))
    it(name, () => printsAsNode(`${program} print("end");`, ["wasmgc", "linear"]), 60_000);

  it("asks for the reference in front, and compares no single characters behind a switch", async () => {
    const program = `function pick(s) { switch (s) { case "a": return 1; case "b": return 2; case "c": return 6; } return 0; }
      var sum = 0; for (var i = 0; i < 4; i++) sum += pick("abcd".charAt(i)); if (sum !== 9 || "abcd".slice(1) === "xyz") throw sum;`;
    const result = await compileAfterRpc(program, { ...runnerOptions(), emitWat: true });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const front = watFunction(result.wat!, "__str_equals");
    expect(front).toMatch(/ref\.eq/);
    expect(front).not.toMatch(/struct\.get|loop/);
    expect(watFunction(result.wat!, "__str_equals_rest")).toMatch(/struct\.get/);
    // The character is read by the only call.
    expect(watFunction(result.wat!, "pick").match(/\bcall\b/g)).toHaveLength(1);
  }, 60_000);
});
