// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";
import { laneOptions } from "./helpers/backend-parity.js";

// Compile patterns inside the program so the dynamic compiler emits each prefix.
const body = String.raw`
var out = "";
function check(pattern, text, flags, start) {
  var re = new RegExp(pattern, flags);
  re.lastIndex = start;
  var m = re.exec(text);
  out += (m ? m.index + ":" + m[0] + ":" + m[1] : "-") + "/" + re.lastIndex + ";";
}
// A start in any part of a group of four still needs the full matcher.
check("[A-Z]?[a-z]+|(?:[?!]|[0-9]+)", "....@1", "g", 1);
check("[^\\x00-\\x2f\\x3a-\\x40\\x5b-\\x7f]+|[a-z]+", "....@3", "g", 0);
check("[^\\x00-\\x7f]", "----雪", "g", 0);
check("[^a-z\\x00-\\x60]", "aa.{", "g", 0);
check("[\\x00-\\x01\\x7f]", "...\x7f", "g", 0);
check("[\\x00-\\x01\\x7f]", "...\0", "g", 1);
check("[A-Z]+|[0-9]", "....xyz", "gi", 0);
check("[a-z]+|[0-9]", "....Kſ", "giu", 0);
check("[a-z]+|[0-9]", "....Kſ", "giv", 0);
check("[\\ud800-\\udbff][\\udc00-\\udfff]", "----😀", "g", 1);
check("(?=[A-Z])[A-Z]+|(?<![x])[a-z]+", "--xAa", "g", 1);
check("(?![123])[0-9]+|[z]", "----12z", "g", 0);
check("[a-z]+|[0-9]", "--x", "gy", 1);
check("[a-z]+|[0-9]", "--x", "y", 2);
check("[a-z]+|[0-9]", "--x", "g", 4);
// Every arm must consume a proved first unit. A zero-width arm can win at a separator.
check("[a-z]|", "--a", "g", 0);
check("[a-z]|(?=!)", "--!a", "g", 1);
check("[a-z]|(?=z*)", "--a", "g", 0);
check("[a-z]|^", "--a", "g", 0);
check("[a-z]|$", "--", "g", 0);
check("[a-z]*", "", "g", 0);
check("[a-z]|(Z)", "--Z", "g", 0);
// A late arm must be respected even when the proof budget runs out.
check("a|".repeat(31) + "Z", "...Z", "g", 0);
check("a|".repeat(32) + "Z", "...Z", "g", 0);
check("a|".repeat(80) + "$", "...", "g", 0);
`;

describe("#10135 start positions of runtime regular expressions", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("preserves step exhaustion before a failing first unit", async () => {
    const source = `
      function check(pattern) {
        try { new RegExp(pattern).test("a".repeat(27)); } catch (error) { return error.name; }
      }
      if (check("(?=(a+)+b)[A-Z]") !== "RangeError") throw 1;
    `;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });
});
