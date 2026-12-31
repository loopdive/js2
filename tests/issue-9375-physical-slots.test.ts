// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { irModuleGlobalRef, irGlobalBindingKey } from "../src/ir/abi-bindings.js";
import { irUnitCallableBindingId } from "../src/ir/core/callable-bindings.js";
import { freezePreparedIrValue } from "../src/ir/program/data.js";
import { sealPhysicalSlots } from "../src/ir/prepared-program/seal-physical-slots.js";
import type { PhysicalDefinedGlobal, PhysicalFunctionSlot } from "../src/ir/prepared-program/program-physical-plan.js";
import { createTestIrClassId, createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("issue-9375-physical-slots");
const scalar = Object.freeze({ kind: "f64" } as const);

function slot(): PhysicalFunctionSlot {
  const fn = ids.next("f");
  return { ...fn, bindingId: irUnitCallableBindingId(fn.unitId), params: [scalar], results: [] };
}

function storage(): PhysicalDefinedGlobal {
  const { name, binding } = irModuleGlobalRef(ids.sourceId, 0, "x");
  return { bindingId: binding.bindingId, name, referenceKey: irGlobalBindingKey(binding), type: scalar, mutable: true };
}

it("retains the planner's records with frozen types and the ordinary plan prototypes", () => {
  const plan = { functions: [slot()], definedGlobals: [storage()] };
  const expected = freezePreparedIrValue(plan);
  sealPhysicalSlots(plan.functions, plan.definedGlobals);
  const actual = freezePreparedIrValue(plan) as typeof plan;
  expect(actual).toStrictEqual(expected);
  for (const [a, b] of [
    [actual.functions[0], plan.functions[0]],
    [actual.definedGlobals[0], plan.definedGlobals[0]],
  ]) {
    expect(a).toBe(b);
    expect(Object.getPrototypeOf(a)).toBeNull();
    expect(Object.isFrozen(a)).toBe(true);
  }
  expect(Object.isFrozen(actual.functions[0]!.params)).toBe(true);
  expect(Object.isFrozen(actual.functions[0]!.results)).toBe(true);
});

it("copies mutable carriers and references without freezing what the caller supplied", () => {
  const type = { kind: "ref_null" as const, typeIdx: 3 };
  const converted = { kind: "sealed-instance" as const, classId: createTestIrClassId("physical-slots") };
  const dynamicCarrier = { kind: "externref" as const };
  const plan = {
    functions: [
      { ...slot(), params: [type] },
      { ...slot(), results: [converted] },
      { ...slot(), dynamicCarrier },
    ],
    definedGlobals: [{ ...storage(), type }],
  };
  sealPhysicalSlots(plan.functions, plan.definedGlobals);
  const actual = freezePreparedIrValue(plan) as typeof plan;
  for (const input of [type, converted, dynamicCarrier]) expect(Object.isFrozen(input)).toBe(false);
  for (const [index, fn] of actual.functions.entries()) expect(fn).not.toBe(plan.functions[index]);
  type.typeIdx = 5;
  expect(actual.definedGlobals[0]!.type.typeIdx).toBe(3);
  expect(actual.functions[0]!.params[0]).toEqual({ kind: "ref_null", typeIdx: 3 });
});
