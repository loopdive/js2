// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 slice Str — the string operations `preparedNativeStringResolver` realises for an owner's body, and the one
// refusal a policy can reach: a length provider that is no carrier field. (#7702) The forged-request tests (wrong
// owner, wrong provider) left with the per-emit occurrence check they attacked.
import { censusRows } from "./helpers/census-occurrences.js";
import { occurrenceAt } from "../src/ir/program/native-string-value-demands.js";
import { describe, expect, it, vi } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { reserveNativeStringLiteralTypes } from "../src/backend/wasmgc/resources/native-string-literals.js";
import { collectNativeStringValueDemands } from "../src/ir/program/native-string-value-demands.js";
import { prepareIrProgramSources, captureTypedIrProgramInput } from "../src/ir/prepared-program/program-source.js";
import { prepareTypedIrProgram } from "../src/ir/prepared-program/program-prepare-ir.js";
import { sourceInput, typedOptions, requireProgram } from "./helpers/typed-program-fixtures.js";
import {
  planNativeStringValuePhysical,
  reserveNativeStringValueResources,
  fillNativeStringValueResources,
  preparedNativeStringResolver,
} from "../src/backend/wasmgc/program/native-string-values.js";

// The functions are called once, so the optimizer would move their bodies into the caller and compute the results.
vi.mock(import("../src/ir/passes/inline-small.js"), async (original) => ({
  ...(await original()),
  inlineSmall: (module) => module,
}));

const SOURCE =
  "function cat(a: string, b: string): string { return a + b; }\n" +
  "function eq(a: string, b: string): boolean { return a === b; }\n" +
  "function len(a: string): number { return a.length; }\n" +
  "export function run(): number { return len(cat('a', 'b')) + (eq('a', 'b') ? 1 : 0); }";

function emitter(len: "native" | "host" = "native") {
  const policy = {
    target: "standalone",
    backend: "wasmgc",
    stringConst: { storage: "native" },
    stringEq: { eq: "native" },
    stringLen: { len },
    stringConcat: { concat: "native" },
  } as const;
  const source = prepareIrProgramSources({
    ...sourceInput({ "./entry.ts": SOURCE }),
    policy,
    nativeStringValueProjection: "standalone-native",
  });
  if (source.kind !== "prepared") throw new Error(source.detail);
  const program = requireProgram(
    prepareTypedIrProgram(captureTypedIrProgramInput(source), { ...typedOptions, policy, runtimePolicies: [policy] }),
  );
  const demands = collectNativeStringValueDemands(program, program.runtime[0]!);
  const outcome = planNativeStringValuePhysical(demands, { representation: "native-string", utf8Storage: false });
  if (outcome.kind !== "planned") throw new Error("expected a planned string setup");
  const tx = new PhysicalModuleReservations(createEmptyModule());
  const types = reserveNativeStringLiteralTypes(tx, outcome.plan.key, false);
  const { outputRequirements } = outcome;
  if (!outputRequirements) throw new Error("expected string output requirements for concatenation");
  const pack = reserveNativeStringValueResources(tx, { demands, plan: outcome.plan, outputRequirements }, types);
  tx.freezeReservations();
  fillNativeStringValueResources(tx, pack);
  // The executable occurrence of each kind, and the unit that owns it.
  const occurrence = (kind: string) => {
    const index = censusRows(demands).findIndex(
      (row) => row.instruction.kind === kind && demands.buffers.at(row.bufferIndex)!.view === "projection",
    );
    const row = occurrenceAt(demands, index)!;
    return { instruction: row.instruction, owner: demands.buffers.at(row.bufferIndex)!.ownerUnitId };
  };
  const resolver = (owner: Parameters<typeof preparedNativeStringResolver>[2]) =>
    preparedNativeStringResolver(tx, pack, owner);
  return { pack, occurrence, resolver };
}

describe("#7354 Str — string operations through preparedNativeStringResolver", () => {
  const s = emitter();
  const eq = s.occurrence("string.eq");
  const len = s.occurrence("string.len");
  const cat = s.occurrence("string.concat");

  it("realises each operation for its own owner", () => {
    expect(s.resolver(eq.owner).emitStringEquals()).toEqual([{ op: "call", funcIdx: s.pack.equality!.equals.handle }]);
    expect(s.resolver(len.owner).emitStringLen()).toEqual([
      { op: "record.get", type: s.pack.strings.layout.anyStrTypeIdx, field: 0 },
    ]);
    expect(s.resolver(cat.owner).emitStringConcat!()).toEqual([{ op: "call", funcIdx: s.pack.output!.concat.handle }]);
  });

  it("refuses string.len when the selected length provider is no carrier field", () => {
    const host = emitter("host");
    expect(() => host.resolver(host.occurrence("string.len").owner).emitStringLen()).toThrow(/carrier field/);
  });
});
