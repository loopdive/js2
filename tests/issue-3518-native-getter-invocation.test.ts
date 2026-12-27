// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closureInvocationPlans, sourceInput } from "./helpers/typed-program-fixtures.js";
import { decodePreparedIrProgram, encodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import type { PreparedIrProgram } from "../src/ir/program/prepared-contracts.js";
import {
  planNativeInvocationRequirements,
  assertNativeInvocationRequirementsIssued,
} from "../src/ir/program/native-invocation-requirements.js";
import {
  requireNativeInvocationReservations,
  requireCompletedNativeInvocation,
  fillNativeInvocationResources,
} from "../src/backend/wasmgc/resources/native-invocation.js";
import { bindNativeSourceClosureCallables } from "../src/backend/wasmgc/resources/native-source-closure-callables.js";
import {
  beginNativeSourceClosureEmission,
  bindNativeSourceClosureUnits,
} from "../src/ir/prepared-program/program-native-invocation.js";
import {
  GETTER_SOURCE,
  CALL_SOURCE,
  prepareGetterProgram,
  getterRequirements,
  getterInvocationFixture,
  freezeGetterInvocation,
  fillGetterInvocationDependencies,
  booleanGetterSource,
  typedBooleanGetter,
} from "./helpers/native-getter-invocation-fixture.js";

let original: PreparedIrProgram;
beforeAll(() => {
  vi.stubEnv("JS2WASM_IR_GVN", "0");
  original = prepareGetterProgram();
});
afterAll(() => vi.unstubAllEnvs());
function actualSourceInvocationPlans(text: string) {
  const input = sourceInput({ "./entry.ts": text });
  return closureInvocationPlans(input);
}

describe("C1-authenticated semantic getter invocation requirements", () => {
  it.each([false, true])("selects the real captured getter without fabricating .call uses, decoded=%s", (decoded) => {
    const program = decoded ? decodePreparedIrProgram(encodePreparedIrProgram(original)) : original;
    const f = getterRequirements(program),
      invocation = f.invocation!;
    expect(invocation).toBeDefined();
    expect(invocation.objectAccess).toBe(f.access);
    expect(invocation.uses).toEqual([]);
    expect(invocation.methodArities).toEqual([0, 1]); // (#7354 O2) 1: the realm may call a setter
    expect(invocation.getterUses).toHaveLength(1);
    expect(invocation.gaps).toEqual([]);
    expect(f.access.gaps.some((gap) => gap.detail.includes("implicit-prototype companion"))).toBe(true);
    const use = invocation.getterUses[0]!,
      demand = f.access.getters[use.getterIndex]!;
    const allocation = f.source.allocations.find((row) => row.occurrence === use.allocationOccurrence)!;
    expect(allocation.liftedUnitId).toBe(use.liftedUnitId);
    expect(allocation.rawAllocationId).toBe(demand.rawAllocationId);
    expect(allocation.allocationId).toBe(demand.allocationId);
    expect(f.source.shapes.find((row) => row.id === use.shapeId)!.captures).toHaveLength(1);
    expect(() => assertNativeInvocationRequirementsIssued(invocation)).not.toThrow();
  });
  it.each([false, true])(
    "retains an actual returned callable without declaring it a getter target, decoded=%s",
    (decoded) => {
      const program = prepareGetterProgram(
        `export function run() {
      const captured = 7;
      const object = { get value() { return function () { return captured; }; } };
      return object.value;
    }`,
        decoded,
      );
      const f = getterRequirements(program);
      expect(f.source.units).toHaveLength(2);
      expect(f.invocation!.getterUses).toHaveLength(1);
      expect(f.invocation!.gaps).toEqual([]);
      expect(f.access.getters[0]!.signature.returnType?.kind).toBe("callable");
      expect(new Set(f.invocation!.getterUses.map((row) => row.liftedUnitId)).size).toBe(1);
    },
  );
  it("retains distinct source allocations for same-signature getters", () => {
    const program = prepareGetterProgram(`export function run(seed: number) {
      const left = { get value() { return seed + 1; } };
      const right = { get value() { return seed + 9; } };
      return left.value + right.value;
    }`);
    const f = getterRequirements(program);
    expect(f.invocation!.getterUses).toHaveLength(2);
    expect(new Set(f.invocation!.getterUses.map((row) => row.liftedUnitId)).size).toBe(2);
    expect(new Set(f.access.getters.map((row) => row.allocationId)).size).toBe(2);
    expect(f.invocation!.methodArities).toEqual([0, 1]);
  });
  it("does not turn a descriptor with no actual Get into a getter use", () => {
    const f = getterRequirements(prepareGetterProgram(GETTER_SOURCE.replace("return object.value;", "return 7;")));
    expect(f.source.units).toHaveLength(1);
    expect(f.access.getters).toEqual([]);
    // (#7354 O2) The define still lets the realm reach an accessor half: its dispatchers, no use.
    expect(f.invocation!.getterUses).toEqual([]);
    expect(f.invocation!.uses).toEqual([]);
    expect(f.invocation!.realmAccessors).toBeDefined();
  });
  it("keeps actual source-call ABI uses independent of an empty C1 getter population", () => {
    const f = getterRequirements(prepareGetterProgram(CALL_SOURCE));
    expect(f.invocation!.uses.some((use) => use.kind === "method" && use.arity === 1)).toBe(true);
    expect(f.invocation!.getterUses).toEqual([]);
    expect(f.invocation!.methodArities).toEqual([1]);
  });
  it("rejects a copied C1 pack after the real issuer positive", () => {
    const f = getterRequirements(original);
    expect(() => assertNativeInvocationRequirementsIssued(f.invocation!)).not.toThrow();
    expect(() =>
      planNativeInvocationRequirements(f.source, { utf8Storage: false, objectAccess: { ...f.access } }),
    ).toThrow(/unissued|detached/);
  });
  it("rejects a genuine foreign-program C1 pack even when serialized source bytes agree", () => {
    const f = getterRequirements(original),
      other = getterRequirements(decodePreparedIrProgram(encodePreparedIrProgram(original)));
    expect(encodePreparedIrProgram(other.program)).toBe(encodePreparedIrProgram(original));
    expect(() =>
      planNativeInvocationRequirements(f.source, { utf8Storage: false, objectAccess: other.access }),
    ).toThrow("different prepared program/projection/allocation owner");
  });
  // (#7519, expected-limit pin until #7804) see `typedBooleanGetter`.
  it("reports unsupported getter result conversion before physical reservation (pinned until #7804)", () => {
    const program = typedBooleanGetter(booleanGetterSource(true), false, false);
    if (!program) return;
    const f = getterRequirements(program);
    expect(f.invocation!.getterUses).toHaveLength(1);
    expect(f.invocation!.gaps.some((gap) => gap.detail.includes("argument/result conversion"))).toBe(true);
  });
  it.each([
    ["unknown getter call", "return outside();", "declare function outside(): number;", ""],
    ["prototype mutation", "(Function.prototype as any).call = outside; return 7;", "declare const outside: any;", ""],
    ["numeric coercion hidden by assertions", "return +(input as unknown as number);", "", "input: any"],
    ["computed getter name", "return 7;", "", "", "get [key]", "const key = 'value';"],
    ["receiver alias", "return 7;", "", "", "get value", "", "const alias = object;"],
    ["receiver write", "return 7;", "", "", "get value", "", "(object as any).value = 4;"],
    ["unknown property read", "return 7;", "", "", "get value", "", "const other = (object as any).unknown;"],
    ["hidden nested call", "const hidden = () => outside(); return 7;", "declare function outside(): number;", ""],
  ])(
    "rejects %s instead of granting a getter syntax exemption",
    (_name, body, declarations, parameter, getter, prelude, use) => {
      const text = `${declarations}
      export function run(${parameter}) {
        ${prelude ?? ""}
        const object = { ${getter ?? "get value"}() { ${body} } };
        ${use ?? ""}
        const fn = function(value: number): number { return value + 3; };
        return fn.call(null, object.value);
      }`;
      expect(actualSourceInvocationPlans(text).size).toBe(0);
    },
  );
  it("rejects exporting a getter receiver beyond the closed source effect proof", () => {
    const text = `export const object = { get value(){ return 7; } };
      export function run(){
        const fn = function(value: number): number { return value + 3; };
        return fn.call(null, object.value);
      }`;
    expect(actualSourceInvocationPlans(text).size).toBe(0);
  });
});

describe("issued method-zero reservation and actual source-body dispatch", () => {
  it("refuses substituted expected invocation requirements", () => {
    const f = getterInvocationFixture(original);
    expect(() => requireNativeInvocationReservations(f.tx, f.pack, { ...f.invocation })).toThrow(
      "substituted expected",
    );
  });
  it("refuses copied expected dependencies even when all their issued resources are identical", () => {
    const f = getterInvocationFixture(original);
    expect(requireNativeInvocationReservations(f.tx, f.pack, f.invocation, f.dependencies)).toBe(f.pack);
    const before = structuredClone(f.module);
    expect(() => requireNativeInvocationReservations(f.tx, f.pack, f.invocation, { ...f.dependencies })).toThrow(
      "substituted expected invocation dependencies",
    );
    expect(f.module).toStrictEqual(before);
  });
  it("refuses a second source closure population on the same ledger", () => {
    const f = getterInvocationFixture(original);
    const other = getterRequirements(prepareGetterProgram(GETTER_SOURCE, false, "./other.ts"));
    const before = structuredClone(f.module);
    expect(() =>
      beginNativeSourceClosureEmission(f.tx, other.source, {
        vectors: f.dependencies.vectors,
        vectorPlan: f.dependencies.vectorPlan,
      }),
    ).toThrow("duplicate planned resource key");
    expect(f.module).toStrictEqual(before);
  });
  it("refuses a same-signature function with a different original slot key", () => {
    const f = getterInvocationFixture(original),
      id = f.invocation.getterUses[0]!.liftedUnitId;
    f.slots.set(id, f.tx.reserveFunction("other:slot", "borrowed", f.signatures.get(id)!));
    f.tx.freezeReservations();
    expect(() => bindNativeSourceClosureCallables(f.tx, f.sourceOwner.types, f.slots, f.invocation)).toThrow(
      "original function slot",
    );
  });
  it("refuses callable bindings issued for a different selection before filling invocation bodies", () => {
    const f = getterInvocationFixture(original);
    const other = planNativeInvocationRequirements(f.source, { utf8Storage: false, objectAccess: f.access })!;
    f.tx.freezeReservations();
    bindNativeSourceClosureUnits(f.tx, f.sourceOwner, f.slots);
    const callables = bindNativeSourceClosureCallables(f.tx, f.sourceOwner.types, f.slots, other);
    fillGetterInvocationDependencies(f);
    const before = structuredClone(f.module);
    expect(() => fillNativeInvocationResources(f.tx, f.pack, callables, f.exception)).toThrow(
      "selected callable requirements differ",
    );
    expect(f.module).toStrictEqual(before);
  });
  it("requires actual lifted body completion after the canonical dispatcher fill", () => {
    const f = getterInvocationFixture(original),
      callables = freezeGetterInvocation(f);
    fillGetterInvocationDependencies(f);
    fillNativeInvocationResources(f.tx, f.pack, callables, f.exception);
    expect(() => requireCompletedNativeInvocation(f.tx, f.pack)).toThrow("missing function fill");
  });
});
