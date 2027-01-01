// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8539 — the SSA types of a prepared function, the object-access pack of one census and the validated allocation
// sites are facts of data that can no longer change: one computation each, however many checks and plans ask.
import { describe, expect, it, vi } from "vitest";
import { allocationSitesOf } from "../src/ir/analysis/alloc-registry.js";
import { deriveNativeObjectAccessRequirements } from "../src/ir/program/native-object-access-requirements.js";
import { preparedValueTypes } from "../src/ir/program/prepared-value-types.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

vi.mock("../src/ir/analysis/alloc-registry.js", async (original) => {
  const actual = await original<typeof import("../src/ir/analysis/alloc-registry.js")>();
  return { ...actual, allocationSitesOf: vi.fn(actual.allocationSitesOf) };
});

const accessors = (count: number) => `export function run(seed: number): number {
  const object = { ${Array.from({ length: count }, (_, i) => `get p${i}(): number { return seed + ${i}; }`).join(", ")} };
  return object.p0;
}`;
const programOf = (source: string) =>
  requireProgram(
    prepareWholeIrProgram({
      ...sourceInput({ "./entry.ts": source }),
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

describe("#8539 — facts of a prepared program once per immutable input", () => {
  it("shares the value types of a prepared function, and walks a changeable copy at every use", () => {
    const fn = programOf(`export function run(a: string): string { return a + "x"; }`).runtime[0]!.prepared
      .functions[0]!;
    expect(preparedValueTypes(fn)).toBe(preparedValueTypes(fn));
    const copy = { ...fn };
    expect(preparedValueTypes(copy)).not.toBe(preparedValueTypes(copy));
    expect(preparedValueTypes(copy)).toEqual(preparedValueTypes(fn));
  });

  it("issues one object-access pack per program and projection", () => {
    const program = programOf(accessors(1));
    const pack = deriveNativeObjectAccessRequirements(program, program.runtime[0]!);
    expect(deriveNativeObjectAccessRequirements(program, program.runtime[0]!)).toBe(pack);
  });

  it("validates the allocation sites as often for many accessor descriptors as for one", () => {
    const validations = (count: number) => {
      const program = programOf(accessors(count));
      vi.mocked(allocationSitesOf).mockClear();
      deriveNativeObjectAccessRequirements(program, program.runtime[0]!);
      return vi.mocked(allocationSitesOf).mock.calls.length;
    };
    expect(validations(1)).toBe(1);
    expect(validations(6)).toBe(1);
  });
});
