// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8657 — The Test262 workers compile with the Prepared self-checks off (scripts/compiler-pool.ts). This is the merge
// queue's run of them on real Test262 files: three files with their assembled harness, as the runner hands them to the
// strict Prepared entry. They are stored because the guard suite runs without the test262 submodule: written on
// 2026-12-23 by assembleOriginalHarness (tests/test262-original-harness.ts), with the goal flags of the runner.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import type { Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

interface AssembledTest {
  readonly file: string;
  readonly source: string;
  readonly inferModuleStrictArguments: boolean;
  readonly scriptGoal: boolean;
}
const sample: readonly AssembledTest[] = JSON.parse(
  readFileSync(new URL("./fixtures/test262-prepared-check-sample.json", import.meta.url), "utf8"),
);

const atStart = preparedValidationEnabled();
afterEach(() => setPreparedValidation(atStart));

describe("#8657 — real Test262 files with every Prepared self-check on", () => {
  it.each(sample)(
    "$file passes all checks and gives the bytes of a compile without them",
    async ({ source, inferModuleStrictArguments, scriptGoal }) => {
      const options = {
        allowJs: true,
        fileName: "test.js",
        sourceMap: false,
        emitWat: false,
        skipSemanticDiagnostics: true,
        target: "standalone",
        backend: "wasmgc",
        deferTopLevelInit: true,
        inferModuleStrictArguments,
        scriptGoal,
        wholeProgram: { kind: "prepared-program-required", version: 1 },
      } as Test262CompileOptions;
      setPreparedValidation(true);
      const checked = await compileAfterRpc(source, options);
      expect(checked.errors.map((error) => error.message)).toEqual([]);
      expect(WebAssembly.validate(checked.binary)).toBe(true);
      setPreparedValidation(false);
      expect((await compileAfterRpc(source, options)).binary).toEqual(checked.binary);
    },
    120_000,
  );
});
