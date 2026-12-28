import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { expectAnswerAsNode } from "./helpers/answers-as-node.js";
import { runTest262File } from "./test262-runner.js";

const residue = [
  "language/expressions/assignment/S11.13.1_A7_T4.js",
  "language/expressions/compound-assignment/S11.13.2_A7.8_T3.js",
  "language/expressions/compound-assignment/S11.13.2_A7.9_T3.js",
] as const;

describe("#3628 legacy Test262 residue", () => {
  for (const relative of residue) {
    it(`${relative} passes`, async () => {
      const result = await runTest262File(resolve("test262/test", relative), "issue-3628", 120_000, "standalone");
      expect(result.status, result.error ?? result.reason ?? "").toBe("pass");
    }, 180_000);
  }

  it("asks a computed key for its text once", () =>
    expectAnswerAsNode(
      `
      let asked = 0;
      function store(base: any, key: any): void { base[key] = "true"; }
      export function test(): string {
        const base: any = {};
        store(base, { toString() { asked++; return ""; } });
        return asked + JSON.stringify(base);
      }`,
      "test",
    ));
});
