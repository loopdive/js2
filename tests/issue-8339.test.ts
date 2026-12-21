// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it } from "vitest";

import { observeModuleData } from "../src/compiler/prepared-finalization-observations.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import type { TypeDef } from "../src/wasm/model/module-records.js";
import { indexPhysicalTypes, physicalTypeDefinition } from "../src/wasm/physical/type-layout.js";

const initial = preparedValidationEnabled();
afterEach(() => setPreparedValidation(initial));

const SOURCE = `
var log = [];
class Point { constructor(x) { this.x = x; } double() { return this.x * 2; } }
function apply(f, value) { return f(value); }
log.push(apply(function (v) { return v + 1; }, new Point(20).double()));
if (log[0] !== 41) throw new Error("wrong result");
`;

function compileProgram(validate: boolean, options: { standaloneAllocationOwnerExport?: string } = {}) {
  setPreparedValidation(validate);
  return compile(SOURCE, {
    ...options,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    allowJs: true,
    fileName: "test.js",
    skipSemanticDiagnostics: true,
    target: "standalone",
    scriptGoal: true,
  });
}

async function binary(validate: boolean): Promise<Uint8Array> {
  const result = await compileProgram(validate);
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  return result.binary;
}

describe("#8339 Prepared compile time", () => {
  it("emits the same bytes with the self-checks on and off", async () => {
    const checked = await binary(true);
    const unchecked = await binary(false);
    expect(checked.length).toBeGreaterThan(0);
    expect(Buffer.from(unchecked).equals(Buffer.from(checked))).toBe(true);
  }, 120_000);

  it.each([true, false])(
    "refuses allocation owner stamping by name with the self-checks %s",
    async (validate) => {
      const result = await compileProgram(validate, { standaloneAllocationOwnerExport: "__own" });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.errors)).toContain("allocation-owner-demand");
    },
    120_000,
  );

  it("observes the module only with the self-checks on", () => {
    const module = { types: [] } as unknown as Parameters<typeof observeModuleData>[0];
    setPreparedValidation(false);
    expect(observeModuleData(module)).toEqual([]);
    setPreparedValidation(true);
    expect(observeModuleData(module)).toHaveLength(2);
  });

  it("reads the definition the flattened type table holds at every index", () => {
    const func: TypeDef = { kind: "func", params: [], results: [] };
    const struct: TypeDef = { kind: "struct", fields: [] };
    const array: TypeDef = { kind: "array", element: { kind: "i32" }, mutable: true };
    const sub: TypeDef = { kind: "sub", superType: null, type: { kind: "struct", fields: [] } };
    const types = [func, { kind: "rec", types: [struct, sub] }, array] as TypeDef[];
    const { entries } = indexPhysicalTypes(types);
    expect(entries).toHaveLength(4);
    for (const { typeIndex, definition } of entries) expect(physicalTypeDefinition(types, typeIndex)).toBe(definition);
    for (const index of [-1, 4, 1.5, Number.NaN]) expect(physicalTypeDefinition(types, index)).toBeUndefined();
  });
});
