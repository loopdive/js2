// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile, type IrObservedOutcome } from "../src/index.js";

function terminal(result: Awaited<ReturnType<typeof compile>>): readonly IrObservedOutcome[] {
  expect(result.irOutcomes).toBeDefined();
  return result.irOutcomes ?? [];
}

describe("#3529 — typed AST-to-IR producer capability gaps", () => {
  it("claims a destructured array literal through the literal plan", async () => {
    const result = await compile(
      `export function test(): number {
        const [a, b, c] = [1, 2, 3];
        return a + b + c;
      }`,
      { fileName: "array-representation.ts", trackIrOutcomes: true, target: "standalone" },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    // `22a72e500a` (feat(3523) R4 gap 4, 2026-08-31, "record a truthful
    // non-executable module-init outcome row") stopped leaving a source with an
    // empty module-init population silent, so the ledger now carries a second
    // row. Keep the exhaustive `toEqual`, so an unexpected third outcome shows.
    // (#7024) The literal plan lowers `const [a, b, c] = [1, 2, 3]` without an
    // array, so `test` no longer demotes at build with
    // `array-representation-unsupported`: it is claimed.
    expect(terminal(result)).toEqual([
      expect.objectContaining({
        displayName: "test",
        kind: "emitted",
        stage: "patch",
        legacyBodyEmitted: false,
        irBodyEmitted: true,
      }),
      expect.objectContaining({
        displayName: "<module-init>",
        unitKind: "module-init",
        kind: "non-executable",
        stage: "select",
        legacyBodyEmitted: false,
        irBodyEmitted: false,
      }),
    ]);
  });

  it("lowers mixed string/boolean addition as a concatenation (#7066)", async () => {
    const result = await compile(
      `export function test(): string {
        return "result: " + (2 > 1);
      }`,
      { fileName: "operand-coercion.ts", trackIrOutcomes: true, target: "standalone" },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(result.irPostClaimErrors ?? []).toEqual([]);
    expect(terminal(result).find((outcome) => outcome.displayName === "test")).toMatchObject({
      kind: "emitted",
      stage: "patch",
      legacyBodyEmitted: false,
      irBodyEmitted: true,
    });
  });
});
