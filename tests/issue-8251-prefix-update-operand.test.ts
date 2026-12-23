// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { Script } from "node:vm";
import { expect, it } from "vitest";
import { detectEarlyErrors } from "../src/compiler/early-errors/index.js";
import {
  compile,
  requiredPreparedEmission,
  requiredPreparedFrontendFailure,
} from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const errors = (source: string) =>
  detectEarlyErrors(ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS), {
    scriptGoal: true,
  });

it.each(["\r", "\n", "\u2028", "\u2029", "/*\n*/"])(
  "requires an operand after a separated update (%j)",
  (separator) => {
    for (const op of ["++", "--"]) {
      const source = "var x = 1; x" + separator + op + ";";
      expect(() => new Script(source)).toThrow(SyntaxError);
      expect(errors(source).map((e) => e.message)).toContain("Expression expected after prefix update operator");
    }
  },
);

it.each(["x\n++y", "x\r--y", "++\nx", "--\ny", "x++", "y--", "++await", "x\n++(y)"])(
  "allows valid Script syntax %j",
  (source) => {
    expect(() => new Script(source)).not.toThrow();
    expect(errors(source)).toEqual([]);
  },
);

it("rejects a missing update operand at EOF in the Prepared frontend", async () => {
  const source = "var x = 1; x\n++";
  const result = await compile(source, runnerOptions());
  expect(result.success).toBe(false);
  expect(requiredPreparedEmission(result)).toBeUndefined();
  expect(requiredPreparedFrontendFailure(result)).toMatchObject({
    phase: "early",
    diagnostics: [{ message: "Expression expected after prefix update operator", severity: "error" }],
    sources: [{ file: "test.js", text: source }],
  });
});
