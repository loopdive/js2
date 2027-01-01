// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { censusRows } from "./helpers/census-occurrences.js";
import { kindNumber } from "../src/ir/core/instruction-fields.js";
import type { IrInstr } from "../src/ir/core/nodes.js";
import { occurrenceAt } from "../src/ir/program/native-string-value-demands.js";
import { describe, expect, it } from "vitest";
import {
  selectNativeStringLiteral,
  planNativeStringLiteral,
} from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import { reserveNativeStringLiteralTypes } from "../src/backend/wasmgc/resources/native-string-literals.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { createEmptyModule } from "../src/ir/types.js";
import {
  collectNativeStringValueDemands,
  type NativeStringValueDemands,
} from "../src/ir/program/native-string-value-demands.js";
import type { NativeBooleanSelection } from "../src/backend/wasmgc/program/native-primitive-boundary-abi.js";
import { planNativeStringValuePhysical } from "../src/backend/wasmgc/program/native-string-values.js";
import { selectNativeValueResources } from "../src/backend/wasmgc/program/native-value-selection.js";
import { prepareTypedIrProgram } from "../src/ir/prepared-program/program-prepare-ir.js";
import { encodePreparedIrProgram, decodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { REALM_CALL_SOURCE } from "./helpers/native-realm-source-integration.js";
import { sourcePacket, typedOptions, requireProgram } from "./helpers/typed-program-fixtures.js";

const policy = { target: "standalone", backend: "wasmgc", stringConst: { storage: "native" } } as const;
const operations = {
  ...policy,
  stringEq: { eq: "native" },
  numberBoundary: { box: "native", unbox: "native" },
  booleanBoundary: { box: "unsupported", unbox: "native" },
} as const;
function genuine(replay = false) {
  const { packet } = sourcePacket({ "./entry.ts": 'export function text(): string { return " hello "; }' });
  const program = requireProgram(prepareTypedIrProgram(packet, { ...typedOptions, policy, runtimePolicies: [policy] }));
  return replay ? decodePreparedIrProgram(encodePreparedIrProgram(program)) : program;
}
describe("canonical native string selection", () => {
  it.each([false, true])("agrees with initializer selection, utf8=%s", (utf8) => {
    const tx = new PhysicalModuleReservations(createEmptyModule());
    const types = reserveNativeStringLiteralTypes(tx, "selection", utf8);
    for (const value of ["", "é".repeat(5001), "x".repeat(10001), "x".repeat(9999) + "😀"])
      for (const encoding of ["ascii", "utf8-guaranteed", "wtf16"] as const) {
        const selected = selectNativeStringLiteral(utf8, utf8, value, encoding);
        const planned = planNativeStringLiteral(types.layout, utf8, value, encoding);
        expect(planned.kind).toBe(selected.kind);
        expect(planned.key).toBe(selected.key);
        if (selected.kind === "callable" && planned.kind === "callable")
          expect(planned.chunks).toEqual(selected.chunks);
      }
  });
  it("distinguishes byte overflow from UTF16 overflow and preserves surrogate boundaries", () => {
    expect(selectNativeStringLiteral(true, true, "é".repeat(5001), "utf8-guaranteed")).toMatchObject({
      kind: "global",
      encoding: "wtf16",
    });
    expect(selectNativeStringLiteral(true, true, "", "ascii").key).toBe("u8:");
    expect(selectNativeStringLiteral(true, true, "", "wtf16").key).toBe("u16:");
    expect(selectNativeStringLiteral(true, false, "", "ascii").key).toBe("u16:");
    expect(() => selectNativeStringLiteral(true, true, "\ud800", "utf8-guaranteed")).toThrow(/surrogate/);
    expect(selectNativeStringLiteral(false, false, "\ud800", "utf8-guaranteed").kind).toBe("global");
    const selection = selectNativeStringLiteral(false, false, "x".repeat(9999) + "😀");
    if (selection.kind !== "callable") throw new Error("expected oversized literal");
    expect(selection.chunks.map((chunk) => chunk.length)).toEqual([10000, 1]);
    expect(selection.chunks.join("")).toBe("x".repeat(9999) + "😀");
  });
});
describe("descriptive projection planning", () => {
  it.each([false, true])("retains source-produced projection demand indices, decoded=%s", (replay) => {
    const program = genuine(replay);
    const demands = collectNativeStringValueDemands(program, program.runtime[0]!);
    const outcome = planNativeStringValuePhysical(demands, { representation: "native-string", utf8Storage: false });
    expect(outcome.kind).toBe("planned");
    if (outcome.kind !== "planned") throw new Error("expected genuine literal plan");
    expect(outcome.plan.mode).toBe("literals");
    expect(outcome.plan.literalUses.length).toBeGreaterThan(0);
    for (const use of outcome.plan.literalUses) {
      const demand = demands.literals[use.demandIndex]!;
      const occurrence = occurrenceAt(demands, demand.occurrence)!;
      expect(demands.buffers.at(occurrence.bufferIndex)!.view).toBe("projection");
      expect(use.cacheKey).toBe("u16: hello ");
    }
    expect(demands.literals.length).toBeGreaterThan(outcome.plan.literalUses.length);
    expect(Object.isFrozen(outcome.plan.literalRequirements)).toBe(true);
    expect(outcome.plan.declarations.map((row) => row.key)).toEqual(
      ["data", "any", "flat", "cons", "hashed", "u16: hello "].map((role) => `${outcome.plan.key}:${role}`),
    );
    expect(outcome.plan.reservationSteps).toEqual(
      outcome.plan.declarations.map((row, index) => ({
        phase: index < 5 ? "string-types" : "resources",
        kind: "reserve",
        resourceKey: row.key,
      })),
    );
    expect(Object.isFrozen(outcome.plan.declarations)).toBe(true);
    expect(Object.isFrozen(outcome.plan.reservationSteps)).toBe(true);
  });
  it("leaves genuine no-demand programs on the existing path", () => {
    const { packet } = sourcePacket();
    const program = requireProgram(prepareTypedIrProgram(packet, typedOptions));
    expect(
      planNativeStringValuePhysical(collectNativeStringValueDemands(program, program.runtime[0]!), {
        representation: "native-string",
        utf8Storage: false,
      }),
    ).toEqual({ kind: "none" });
  });
  it("rejects a mismatched descriptive census after its genuine positive", () => {
    const program = genuine();
    const demands = collectNativeStringValueDemands(program, program.runtime[0]!);
    expect(planNativeStringValuePhysical(demands, { representation: "native-string", utf8Storage: false }).kind).toBe(
      "planned",
    );
    expect(() =>
      planNativeStringValuePhysical(
        { ...demands, literals: [] },
        { representation: "native-string", utf8Storage: false },
      ),
    ).toThrow(/census/);
  });
});

describe("(#8682) the value resources a program selects", () => {
  const nothing = { numbers: false, equality: false, lengths: false, calls: false, generatorFrames: false };
  const callable = (symbol: string) => ({ kind: "callable", target: { binding: { kind: "runtime", symbol } } });
  /** Demands of the one instruction in `view`, in a program with `owner` as its function and `table` as its literals. */
  const demandsOf = (instruction: { readonly kind: string }, view = "projection", owner: object = {}, table?: object) =>
    ({
      program: { runtimeSupport: table },
      occurrences: {
        bufferIndices: [0],
        instructionIndices: [0],
        kinds: [kindNumber(instruction.kind as IrInstr["kind"])],
      },
      buffers: [{ view, ownerUnitId: "unit", instructions: [instruction] }],
      owners: [{ unitId: "unit", projectedFunction: owner }],
    }) as unknown as NativeStringValueDemands;
  const idle = { kind: "const" };
  const intrinsic = (id: string, provider?: object) => ({ kind: "intrinsic", id, provider });
  const select = (demands: NativeStringValueDemands, ...rest: [NativeBooleanSelection?, boolean?, NativeRealm?]) =>
    selectNativeValueResources(demands, rest[0], rest[1] ?? false, rest[2]);
  type NativeRealm = Parameters<typeof selectNativeValueResources>[3];

  it.each([
    ["nothing", idle, nothing],
    ["string equality", { kind: "string.eq" }, { ...nothing, equality: true }],
    ["a string's length", { kind: "string.len" }, { ...nothing, lengths: true }],
    ["a reader of numbers", intrinsic("js.number.unbox"), { ...nothing, numbers: true }],
    ["typeof number", intrinsic("js.value.is_number"), { ...nothing, numbers: true }],
    ["the shared box", intrinsic("js.number.box", callable("__box_number")), { ...nothing, numbers: true }],
    ["another box", intrinsic("js.number.box", callable("other")), nothing],
  ])("selects for %s", (_, instruction, expected) => {
    expect(select(demandsOf(instruction))).toEqual(expected);
    expect(select(demandsOf(instruction, "program"))).toEqual(nothing);
  });
  it("selects dynamic values and the numbers they imply", () => {
    const selection = select(demandsOf(intrinsic("js.value.strict_eq")));
    expect(selection).toMatchObject({ numbers: true, equality: false });
    expect(selection.dynamicValues).toMatchObject({ strictEq: true, undefinedValue: false, toBoolean: false });
    const withBigInts = { features: [], intrinsics: ["%BigInt%"] };
    expect(select(demandsOf(intrinsic("js.value.strict_eq")), undefined, false, withBigInts)).toMatchObject({
      dynamicValues: { bigInts: true },
    });
    const withFlags = { features: [], intrinsics: ["%get RegExp.prototype.flags%"] };
    expect(select(demandsOf(idle), undefined, false, withFlags)).toMatchObject({
      dynamicValues: { toBoolean: true },
    });
  });
  it("selects undefined for a generator's frame", () => {
    expect(select(demandsOf(idle, "projection", { asyncPlan: { kind: "generator" } }))).toMatchObject({
      generatorFrames: true,
      dynamicValues: { undefinedValue: true },
    });
  });
  it("takes the table of RegExp literals, or an empty one where only the realm needs the carrier", () => {
    const realm = { features: ["js.object.is-regexp"], intrinsics: [] } as const;
    const table = { regexpLiterals: { rows: [{ program: "row" }] } };
    expect(select(demandsOf(idle, "projection", {}, table), undefined, false, realm).regexpPrograms).toEqual(["row"]);
    expect(select(demandsOf(idle), undefined, false, realm)).toEqual({ ...nothing, regexpPrograms: [] });
  });
  it("selects what the invocation and the Booleans need without a use in the program", () => {
    expect(select(demandsOf(idle), undefined, true)).toEqual({ ...nothing, numbers: true, calls: true });
    const booleans = { unbox: true };
    expect(select(demandsOf(idle), booleans)).toEqual({ ...nothing, numbers: true, booleans });
  });
  it("finds the call of a closure in a real program, and selects once for many uses", () => {
    const real = (entry: string) => {
      const { packet } = sourcePacket({ "./entry.ts": entry });
      const options = { ...typedOptions, policy: operations, runtimePolicies: [operations] };
      const program = requireProgram(prepareTypedIrProgram(packet, options));
      return collectNativeStringValueDemands(program, program.runtime[0]!);
    };
    expect(select(real(REALM_CALL_SOURCE))).toMatchObject({ numbers: true, calls: true });
    const compare = (test: string) => real(`export function same(a: string, b: string): boolean { return ${test}; }`);
    const [once, twice] = [compare("a === b"), compare('a === b || b === "x"')];
    expect(censusRows(twice).length).toBeGreaterThan(censusRows(once).length);
    expect(select(twice)).toEqual(select(once));
  });
});
