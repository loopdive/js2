// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { booleanGetterSource, typedBooleanGetter } from "./helpers/native-getter-invocation-fixture.js";
import { getterResourceFixture } from "./helpers/native-getter-resource-fixture.js";
import {
  planNativeStringValuePhysical,
  reserveNativeStringValueResources,
} from "../src/backend/wasmgc/program/native-string-values.js";
import { collectNativeStringValueDemands } from "../src/ir/program/native-string-value-demands.js";
import { createEmptyModule } from "../src/ir/types.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { reserveNativeStringLiteralTypes } from "../src/backend/wasmgc/resources/native-string-literals.js";

const BOOLEAN = booleanGetterSource(true);
beforeAll(() => vi.stubEnv("JS2WASM_IR_GVN", "0"));
afterAll(() => vi.unstubAllEnvs());

describe("genuine getter demands join native values before reservation", () => {
  it.each([false, true])("refuses implicit getter boxing when native policy is disabled, decoded=%s", (decoded) => {
    const program = typedBooleanGetter(BOOLEAN, decoded, false);
    if (!program) return;
    const demands = collectNativeStringValueDemands(program, program.runtime[0]!);
    const result = planNativeStringValuePhysical(demands, { representation: "native-string", utf8Storage: false });
    expect(result.kind).toBe("unsupported");
    if (result.kind !== "planned" && result.kind !== "none") {
      expect(result.detail).toMatch(/explicit native Boolean boxing policy/);
      expect(result.unitId).toBeDefined();
      expect(result.location).toBeDefined();
    }
  });
  it.each(["absent", "copied", "foreign", "recipe"] as const)(
    "rejects %s authority before adding reservations",
    (mutation) => {
      const program = typedBooleanGetter(BOOLEAN);
      if (!program) return;
      const f = getterResourceFixture(program);
      const module = createEmptyModule(),
        tx = new PhysicalModuleReservations(module);
      const types = reserveNativeStringLiteralTypes(tx, f.resourceInput.plan.key, false);
      const input = { ...f.resourceInput };
      if (mutation === "absent") Object.assign(input, { invocationRequirements: undefined });
      else if (mutation === "copied") input.invocationRequirements = { ...f.invocation };
      else if (mutation === "foreign")
        input.invocationRequirements = getterResourceFixture(typedBooleanGetter(BOOLEAN, true)!).invocation;
      else input.plan = { ...input.plan, booleans: { unbox: true } };
      const before = structuredClone(module);
      expect(() => reserveNativeStringValueResources(tx, input, types)).toThrow(
        /invocation|demand|owner|plan|unissued|copied/,
      );
      expect(module).toEqual(before);
    },
  );
  it("refuses a raw Boolean projection even with a real unrelated getter", () => {
    const original = typedBooleanGetter(BOOLEAN);
    if (!original) return;
    const program = {
      ...original,
      ir: { ...original.ir, functions: structuredClone(original.ir.functions) },
      runtime: original.runtime.map((projection) => ({
        ...projection,
        prepared: { ...projection.prepared, functions: structuredClone(projection.prepared.functions) },
      })),
    };
    let changed = 0;
    for (const functions of [program.ir.functions, program.runtime[0]!.prepared.functions])
      for (const fn of functions)
        for (const block of fn.blocks) {
          const create = block.instrs.find(
            (instruction) =>
              instruction.kind === "call" &&
              instruction.target.binding.kind === "intrinsic" &&
              instruction.target.binding.symbol === "js.object.create-default",
          );
          for (const instruction of block.instrs)
            if (
              instruction.kind === "intrinsic" &&
              instruction.id === "js.boolean.unbox" &&
              create?.result !== null &&
              create?.result !== undefined
            ) {
              instruction.args = [create.result];
              changed++;
            }
        }
    expect(changed).toBe(2);
    const result = planNativeStringValuePhysical(collectNativeStringValueDemands(program, program.runtime[0]!), {
      representation: "native-string",
      utf8Storage: false,
    });
    expect(result.kind).toBe("unsupported");
    if (result.kind !== "planned" && result.kind !== "none")
      expect(result.detail).toMatch(/exact keyed Get result proof/);
  });
});
