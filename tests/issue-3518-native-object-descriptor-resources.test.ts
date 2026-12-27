// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { occurrenceAt } from "../src/ir/program/native-string-value-demands.js";
import { describe, expect, it } from "vitest";
import {
  descriptorFixture,
  completeDescriptorFixture,
  fillDescriptorDependencies,
  descriptorSource,
} from "./helpers/native-descriptor-fixture.js";
import {
  deriveNativeObjectAccessRequirements,
  assertNativeObjectAccessRequirementsCurrent,
} from "../src/ir/program/native-object-access-requirements.js";
import {
  declareNativeObjectDescriptorResources,
  reserveNativeObjectDescriptorResources,
  requireNativeObjectDescriptorReservations,
  fillNativeObjectDescriptorResources,
  requireCompletedNativeObjectDescriptors,
  nativeObjectDescriptorReservationInventory,
} from "../src/backend/wasmgc/resources/native-object-descriptors.js";
import {
  declareNativeObjectSameValueResources,
  reserveNativeObjectSameValueResources,
  requireNativeObjectSameValueReservations,
  requireCompletedNativeObjectSameValue,
} from "../src/backend/wasmgc/resources/native-object-same-value.js";

describe("genuine ordinary getter C1 census", () => {
  it.each([false, true])("retains actual source/descriptor/allocation associations decoded=%s", (decoded) => {
    const { program, projection } = descriptorSource(decoded);
    const access = deriveNativeObjectAccessRequirements(program, projection);
    assertNativeObjectAccessRequirementsCurrent(access);
    expect(access.uses.map((row) => row.feature)).toEqual([
      "js.object.create-default",
      "js.object.define-accessor",
      "js.object.define-accessor",
      "js.object.get",
    ]);
    expect(access.getters).toHaveLength(1);
    const getter = access.getters[0]!;
    expect(getter.actualArity).toBe(0);
    const allocation = occurrenceAt(access.demands, getter.allocationOccurrence)!.instruction;
    expect(allocation.kind).toBe("closure.new");
    if (allocation.kind !== "closure.new") throw Error("missing real getter allocation");
    expect(getter.rawAllocationId).toBe(allocation.alloc);
    expect(getter.captures).toEqual(allocation.captures);
    expect(getter.captureTypes).toEqual(allocation.captureFieldTypes);
    expect(access.gaps.some((row) => row.detail.includes("implicit-prototype"))).toBe(true);
    expect(() => assertNativeObjectAccessRequirementsCurrent({ ...access })).toThrow("unissued");
  });
});
describe("issued SameValue dependency", () => {
  it("completes only after the actual primitive and string providers", () => {
    const f = descriptorFixture();
    expect(
      Object.is(requireNativeObjectSameValueReservations(f.tx, f.sameValue, f.sameValueDependencies), f.sameValue),
    ).toBe(true);
    expect(() => requireCompletedNativeObjectSameValue(f.tx, f.sameValue, f.sameValueDependencies)).toThrow(
      "missing canonical fill",
    );
    completeDescriptorFixture(f);
    expect(
      Object.is(requireCompletedNativeObjectSameValue(f.tx, f.sameValue, f.sameValueDependencies), f.sameValue),
    ).toBe(true);
  });
  it.each(["booleans", "bigints", "values", "equality"] as const)("rejects copied %s before allocation", (role) => {
    const f = descriptorFixture(),
      before = structuredClone(f.module);
    const changed = { ...f.sameValueDependencies, [role]: { ...f.sameValueDependencies[role] } };
    expect(() =>
      reserveNativeObjectSameValueResources(f.tx, "bad", changed, declareNativeObjectSameValueResources("bad")),
    ).toThrow();
    expect(f.module).toStrictEqual(before);
  });
  it("rejects replaced dependencies and post-fill body mutation", () => {
    const f = descriptorFixture();
    completeDescriptorFixture(f);
    requireCompletedNativeObjectSameValue(f.tx, f.sameValue, f.sameValueDependencies);
    expect(() => requireNativeObjectSameValueReservations(f.tx, f.sameValue, { ...f.sameValueDependencies })).toThrow(
      "foreign expected dependencies",
    );
    f.sameValue.sameValue.object.body.push({ op: "nop" });
    expect(() => f.tx.seal()).toThrow("altered completed function");
  });
});
describe("issued descriptor installation owner", () => {
  it("owns all five functions and preserves the exact canonical void signatures", () => {
    const f = descriptorFixture(true),
      inventory = nativeObjectDescriptorReservationInventory(f.tx, f.pack, f.dependencies);
    expect(inventory.plan.declarations).toHaveLength(5);
    expect(inventory.functions).toHaveLength(5);
    expect(
      inventory.plan.declarations
        .slice(2)
        .every((row) => row.space === "function" && row.signature.results.length === 0),
    ).toBe(true);
    expect(f.module.exports).toEqual([]);
    completeDescriptorFixture(f);
    expect(Object.is(requireCompletedNativeObjectDescriptors(f.tx, f.pack, f.dependencies), f.pack)).toBe(true);
  });
  it.each(["pack", "dependencies", "access", "storage", "sameValue", "errors", "closures"] as const)(
    "rejects copied %s after a positive control",
    (role) => {
      const f = descriptorFixture();
      requireNativeObjectDescriptorReservations(f.tx, f.pack, f.dependencies);
      if (role === "pack" || role === "dependencies") {
        expect(() =>
          requireNativeObjectDescriptorReservations(
            f.tx,
            role === "pack" ? { ...f.pack } : f.pack,
            role === "dependencies" ? { ...f.dependencies } : f.dependencies,
          ),
        ).toThrow();
      } else {
        const before = structuredClone(f.module);
        expect(() =>
          reserveNativeObjectDescriptorResources(
            f.tx,
            "bad",
            { ...f.dependencies, [role]: { ...f.dependencies[role] } },
            declareNativeObjectDescriptorResources("bad"),
          ),
        ).toThrow();
        expect(f.module).toStrictEqual(before);
      }
    },
  );
  it("refuses a late declaration collision before any partial reservation", () => {
    const f = descriptorFixture();
    f.tx.reserveFunction("next:define-attributes", "collision", { params: [], results: [] });
    const before = structuredClone(f.module);
    expect(() =>
      reserveNativeObjectDescriptorResources(
        f.tx,
        "next",
        f.dependencies,
        declareNativeObjectDescriptorResources("next"),
      ),
    ).toThrow();
    expect(f.module).toStrictEqual(before);
  });
  it("requires dependency completion before filling any own function", () => {
    const f = descriptorFixture();
    f.tx.freezeReservations();
    const before = structuredClone(f.module);
    expect(() => fillNativeObjectDescriptorResources(f.tx, f.pack, f.exception)).toThrow();
    expect(f.module).toStrictEqual(before);
  });
  it("does not authenticate an external fill", () => {
    const f = descriptorFixture();
    f.tx.freezeReservations();
    fillDescriptorDependencies(f);
    f.tx.fillFunction(f.pack.defineData, { locals: [], body: [] });
    expect(() => requireCompletedNativeObjectDescriptors(f.tx, f.pack, f.dependencies)).toThrow(
      "missing canonical fill",
    );
    expect(() => fillNativeObjectDescriptorResources(f.tx, f.pack, f.exception)).toThrow("duplicate function fill");
  });
  it("rejects a foreign exception token before filling any own body", () => {
    const f = descriptorFixture(),
      other = descriptorFixture();
    f.tx.freezeReservations();
    fillDescriptorDependencies(f);
    const before = structuredClone(f.module);
    expect(() => fillNativeObjectDescriptorResources(f.tx, f.pack, other.exception)).toThrow();
    // Not toStrictEqual: owned function data keeps a private array prototype that structuredClone drops.
    expect(f.module).toEqual(before);
  });
  it("retains post-completion body currentness", () => {
    const f = descriptorFixture();
    completeDescriptorFixture(f);
    requireCompletedNativeObjectDescriptors(f.tx, f.pack, f.dependencies);
    f.pack.defineAccessor.object.body.push({ op: "nop" });
    expect(() => f.tx.seal()).toThrow("altered completed function");
  });
});
