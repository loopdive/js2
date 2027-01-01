// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8657 — Two Prepared checks that catch real planner errors no longer repeat all their work per operation: a region
// is compared once per pair of buffers, a call route's ABI entry once per route. These tests guard the refusals, with
// the self-checks on and off; they do not count comparisons.
import { censusBuffers, censusRows } from "./helpers/census-occurrences.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nativeCallAbiBindings } from "../src/backend/wasmgc/program/native-invocation-abi.js";
import { irCallableBindingKey } from "../src/ir/core/callable-bindings.js";
import { deriveNativeObjectAccessRequirements } from "../src/ir/program/native-object-access-requirements.js";
import * as demandCensus from "../src/ir/program/native-string-value-demands.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

const atStart = preparedValidationEnabled();
afterEach(() => {
  setPreparedValidation(atStart);
  vi.restoreAllMocks();
});

/** Two reads outside and two inside a branch: one call route, two instruction buffers. */
const program = requireProgram(
  prepareWholeIrProgram({
    ...sourceInput({
      "./entry.ts": `export function run(seed: number): number {
  const object = { get a(): number { return seed; }, get b(): number { return seed + 1; } };
  let sum = object.a + object.b;
  if (seed > 1) { sum = sum + object.a + object.b; }
  return sum;
}`,
    }),
    policy: {
      backend: "wasmgc",
      target: "standalone",
      stringConst: { storage: "native" },
      stringConcat: { concat: "native" },
      numberBoundary: { box: "native", unbox: "native" },
    },
    nativeStringValueProjection: "standalone-native",
  }),
);
const projection = program.runtime[0]!;
const demands = demandCensus.collectNativeStringValueDemands(program, projection);
const objectCalls = (view: "program" | "projection") =>
  censusRows(demands).flatMap((row, occurrence) => {
    const buffer = demands.buffers.at(row.bufferIndex)!;
    if (row.instruction.kind !== "call" || buffer.view !== view) return [];
    const { target } = row.instruction;
    if (target.binding.kind !== "intrinsic" || !target.binding.symbol.startsWith("js.object.")) return [];
    return [{ occurrence, call: row.instruction, bufferIndex: row.bufferIndex, ownerUnitId: buffer.ownerUnitId }];
  });
const projectedCalls = objectCalls("projection");

describe.each([true, false])("#8657 — checks that stay on, self-checks %s", (on) => {
  it("refuses a later buffer whose region changed across the projection", () => {
    setPreparedValidation(on);
    const last = projectedCalls.at(-1)!.bufferIndex;
    expect(new Set(projectedCalls.map((row) => row.bufferIndex)).size).toBeGreaterThan(1);
    expect(() => deriveNativeObjectAccessRequirements(program, projection)).not.toThrow();
    const buffers = censusBuffers(demands).map((row, index) =>
      index === last ? { ...row, path: { within: row.path, instructionIndex: 7, childBufferIndex: 7 } } : row,
    );
    vi.spyOn(demandCensus, "collectNativeStringValueDemands").mockReturnValue({ ...demands, buffers });
    expect(() => deriveNativeObjectAccessRequirements(program, projection)).toThrow(
      "property operation region changed across projection",
    );
  });

  it("refuses a later operation of a compared buffer that pairs with another region", () => {
    setPreparedValidation(on);
    // The projected operation stays in its buffer; its semantic original moves to the other one.
    const semantic = objectCalls("program");
    const moved = semantic.findLast((row) => row.bufferIndex === semantic.at(-1)!.bufferIndex)!;
    const other = semantic.find((row) => row.bufferIndex !== moved.bufferIndex)!;
    const { bufferIndices } = demands.occurrences;
    const occurrences = {
      ...demands.occurrences,
      bufferIndices: [...bufferIndices].with(moved.occurrence, demands.buffers.length),
    };
    const { instructions } = demands.buffers.at(moved.bufferIndex)!;
    const rows = censusBuffers(demands);
    const buffers = [...rows, { ...rows[other.bufferIndex]!, instructions }];
    expect(semantic.filter((row) => row.bufferIndex === moved.bufferIndex).length).toBeGreaterThan(1);
    vi.spyOn(demandCensus, "collectNativeStringValueDemands").mockReturnValue({ ...demands, buffers, occurrences });
    expect(() => deriveNativeObjectAccessRequirements(program, projection)).toThrow(
      "property operation region changed across projection",
    );
  });

  it("refuses a later call of a bound route with another signature or resource", () => {
    setPreparedValidation(on);
    const route = (row: (typeof projectedCalls)[number]) => irCallableBindingKey(row.call.target.binding);
    const [first, second] = projectedCalls
      .map((row) => projectedCalls.filter((other) => route(other) === route(row)))
      .find((rows) => rows.length > 1)!;
    const use = ({ occurrence, ownerUnitId }: (typeof projectedCalls)[number], resourceKey = "served") => ({
      occurrence,
      ownerUnitId,
      resourceKey,
    });
    const uses = [use(first!), use(second!)];
    expect(nativeCallAbiBindings(demands, uses, 0, "test ABI")).toHaveLength(1);
    const changed = { ...second!.call, resultType: { kind: "string" as const } };
    const buffers = censusBuffers(demands).map((row, index) =>
      index === second!.bufferIndex
        ? { ...row, instructions: row.instructions.map((op) => (op === second!.call ? changed : op)) }
        : row,
    );
    expect(() => nativeCallAbiBindings({ ...demands, buffers }, uses, 0, "test ABI")).toThrow(
      "test ABI: inconsistent call signatures",
    );
    expect(() => nativeCallAbiBindings(demands, [uses[0]!, use(second!, "other")], 0, "test ABI")).toThrow(
      "test ABI: inconsistent call signatures",
    );
  });
});
