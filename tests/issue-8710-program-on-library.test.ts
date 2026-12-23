// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8710) A program that holds the whole runtime says so in its stored form. What it is compiled on, and what it does,
// is in the test of issue 8635.

import { beforeAll, describe, expect, it, vi } from "vitest";
import * as driver from "../src/compiler/ir-program-driver.js";
import { decodePreparedIrProgram, encodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";

type DriverInput = Parameters<typeof driver.runIrProgramDriver>;

/** What the compiler hands to the driver for `source`. */
async function driverInput(source: string): Promise<DriverInput> {
  let captured: DriverInput | undefined;
  const real = driver.runIrProgramDriver;
  vi.spyOn(driver, "runIrProgramDriver").mockImplementationOnce((...args: DriverInput) => {
    captured = args;
    return real(...args);
  });
  const compiled = await compile(source, {
    fileName: "test.js",
    allowJs: true,
    target: "standalone",
    scriptGoal: true,
    skipSemanticDiagnostics: true,
    sourceMap: false,
    emitWat: false,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  } as Test262CompileOptions);
  if (!captured) throw new Error(`the program never reached the driver: ${compiled.errors[0]?.message}`);
  return captured;
}

describe("a program that holds the whole runtime", () => {
  // The self-checks of a whole runtime need more memory than a test worker has.
  beforeAll(() => setPreparedValidation(false));

  it("keeps the whole runtime when the program is stored", async () => {
    const [input] = await driverInput("1;");
    const prepared = prepareWholeIrProgram({ ...input, libraryRole: "on-library" });
    if (prepared.kind !== "prepared") throw new Error(prepared.detail);
    expect(decodePreparedIrProgram(encodePreparedIrProgram(prepared.program)).wholeRuntime).toBe(true);
  }, 120_000);
});
