// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { requireProgram } from "./helpers/typed-program-fixtures.js";
import { encodePreparedIrProgram, decodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { planNativeSourceClosureRequirements } from "../src/ir/program/native-source-closure-requirements.js";
import { preparedCodeStrictness } from "../src/compiler/prepared-code-strictness.js";

describe("source parameter facts across physical preparation", () => {
  it("retains genuine captured String source facts through preparation and decoding", () => {
    const source = analyzeMultiSource(
      {
        "./entry.ts": `export function run(): number {
      const captured = "abc";
      const fn = function(value: string, count: number = 1): number {
        return value.length + captured.length + count;
      };
      return fn("de", 2);
    }`,
      },
      "./entry.ts",
    );
    const original = requireProgram(
      prepareWholeIrProgram({
        sourceFiles: source.sourceFiles,
        entrySource: source.entryFile,
        checker: source.checker,
        // (#7489) The compiler's strictness, as `compiler.ts` passes it: a function object's own `caller` reads it.
        codeStrictness: preparedCodeStrictness(undefined),
        deferTopLevelInit: false,
        policy: {
          target: "standalone",
          backend: "wasmgc",
          numberBoundary: { box: "native", unbox: "native" },
          stringConst: { storage: "native" },
          stringLen: { len: "native" },
        },
      }),
    );
    for (const program of [original, decodePreparedIrProgram(encodePreparedIrProgram(original))]) {
      const projection = program.runtime[0]!;
      const requirements = planNativeSourceClosureRequirements(program, projection);
      expect(requirements).toBeDefined();
      expect(requirements!.units).toHaveLength(1);
      expect(requirements!.allocations).toHaveLength(2);
      expect(new Set(requirements!.allocations.map((row) => row.allocationId)).size).toBe(1);
      expect(new Set(requirements!.allocations.map((row) => row.ownerUnitId)).size).toBe(1);
      const unitId = requirements!.units[0]!.unitId;
      const semantic = program.ir.functions.find((fn) => fn.unitId === unitId)!;
      const physical = projection.prepared.functions.find((fn) => fn.unitId === unitId)!;
      expect(semantic.sourceUnit).toBe(true);
      expect(physical.sourceUnit).toBe(true);
      expect(semantic.closureSubtype!.captureFieldTypes.some((type) => type.kind === "string")).toBe(true);
      expect(physical.closureSubtype!.captureFieldTypes.some((type) => type.kind === "string")).toBe(true);
      for (const fn of [semantic, physical])
        expect(fn.closureSubtype!.parameters).toEqual({ kind: "fixed", count: 2, publicLength: 1 });
    }
  });
});
