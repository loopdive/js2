// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { prepareIrProgramSources, captureTypedIrProgramInput } from "../src/ir/prepared-program/program-source.js";
import { prepareTypedIrProgram } from "../src/ir/prepared-program/program-prepare-ir.js";
import { decodePreparedIrProgram, encodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { assertPreparedIrProgram } from "../src/ir/program-validation.js";
import {
  collectNativeStringValueDemands,
  type NativeStringValueDemands,
} from "../src/ir/program/native-string-value-demands.js";
import {
  assertNativeStringOutputRequirementsCurrent,
  deriveNativeStringOutputRequirements,
  type NativeStringOutputRequirements,
  type NativeStringOutputUse,
} from "../src/ir/program/native-string-output-requirements.js";
import {
  nativeAsyncCallableValueTypes,
  NATIVE_ASYNC_CALLABLE_DECLARATIONS,
} from "../src/ir/runtime/native-async-callables.js";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { IR_STRING_CONCAT_FN, irStringConcatManySymbol } from "../src/ir/core/string-callables.js";
import {
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrInstrStringConcat,
} from "../src/ir/core/nodes.js";
import type { PreparedIrProgram } from "../src/ir/program/prepared-contracts.js";
import { captureNativeFamilyRuntimeSupport } from "./helpers/native-family-runtime-support.js";
import { liveStartupFiles, sourceInput, typedOptions, requireProgram } from "./helpers/typed-program-fixtures.js";
import { frozenFixture } from "./helpers/rebuilt-prepared-data.js";

const ORIGINAL = readFileSync(new URL("../website/playground/examples/js/async.ts", import.meta.url), "utf8");
const policy = {
  backend: "wasmgc",
  target: "standalone",
  stringConst: { storage: "native" },
  stringConcat: { concat: "native" },
} as const;
const prepared = new Map<string, PreparedIrProgram>();
let artifactDirectory: string;

function callCounts(fn: IrFunction) {
  const count = (instructions: readonly IrInstr[]): number => {
    let total = 0;
    for (const root of instructions)
      forEachInstrDeep(root, (instruction) => {
        if (instruction.kind === "call") total++;
      });
    return total;
  };
  return {
    unitId: fn.unitId,
    name: fn.name,
    blockCalls: fn.blocks.reduce((sum, block) => sum + count(block.instrs), 0),
    asyncPlanCalls: fn.asyncPlan?.states.reduce((sum, state) => sum + count(state.body), 0) ?? 0,
  };
}

function prepare(
  gvnMode: "off" | "on",
  files = { "./entry.ts": ORIGINAL },
  family = true,
  selectedPolicy: typeof policy & { readonly stringLen?: { readonly len: "native" } } = policy,
): PreparedIrProgram {
  const source = prepareIrProgramSources({
    ...sourceInput(files),
    policy: selectedPolicy,
    ...(family
      ? { promiseDelayProjection: "standalone-native" as const, asyncFamilyProjection: "standalone-native" as const }
      : {}),
  });
  if (source.kind !== "prepared") throw new Error(`${source.kind}: ${source.detail}`);
  if (family) {
    expect(source.ir.functions).toHaveLength(5);
    writeFileSync(
      `${artifactDirectory}/${gvnMode}-source-stage.json`,
      JSON.stringify(
        {
          sourceSha256: createHash("sha256").update(ORIGINAL).digest("hex"),
          inventory: source.inventory,
          functions: source.ir.functions,
          callCounts: source.ir.functions.map(callCounts),
        },
        null,
        2,
      ),
    );
  }
  const packet = family
    ? captureNativeFamilyRuntimeSupport(source, selectedPolicy)
    : captureTypedIrProgramInput(source);
  const program = requireProgram(
    prepareTypedIrProgram(packet, {
      ...typedOptions,
      policy: selectedPolicy,
      runtimePolicies: [selectedPolicy],
      controls: { ...typedOptions.controls, gvnMode },
    }),
  );
  assertPreparedIrProgram(program);
  return program;
}
/** The census of `program` frozen as it now stands: edit an `editable` copy before this, never after. */
function census(program: PreparedIrProgram): NativeStringValueDemands {
  return collectNativeStringValueDemands(frozenFixture(program), program.runtime[0]!);
}
function derive(program: PreparedIrProgram) {
  return deriveNativeStringOutputRequirements(census(program), frozenFixture({ emptyIdentity: false }));
}
function requireOutput(demands: NativeStringValueDemands, emptyIdentity = false): NativeStringOutputRequirements {
  const result = deriveNativeStringOutputRequirements(demands, frozenFixture({ emptyIdentity }));
  if (!("demands" in result)) throw new Error(`${result.kind}: ${result.detail}`);
  assertNativeStringOutputRequirementsCurrent(result);
  return result;
}
function isolatedCopy(original: PreparedIrProgram) {
  const old = original.runtime[0]!;
  const projection = {
    ...old,
    prepared: {
      ...old.prepared,
      functions: structuredClone(old.prepared.functions),
      manifest: structuredClone(old.prepared.manifest),
    },
  };
  const program = {
    ...original,
    ir: { ...original.ir, functions: structuredClone(original.ir.functions) },
    allocations: structuredClone(original.allocations),
    runtime: [projection],
  };
  return { program, projection };
}
/**
 * Isolated copies of real prepared bodies, for positive-first corruption probes only. The positive runs over a frozen
 * twin (#7704: requirements are issued only over frozen data); `demands` locates the instructions to edit in the copy.
 */
function editable(original = prepared.get("off:original")!) {
  const positive = requireOutput(census(isolatedCopy(original).program));
  const { program, projection } = isolatedCopy(original);
  return { program, projection, demands: collectNativeStringValueDemands(program, projection), positive };
}
function selectedInstruction<K extends NativeStringOutputUse["kind"]>(
  data: ReturnType<typeof editable>,
  kind: K,
): K extends "binary-concat" ? IrInstrStringConcat : IrInstrCall {
  const use = data.positive.uses.find((row) => row.kind === kind);
  expect(use, `positive ${kind} selection`).toBeDefined();
  const instruction = data.demands.occurrences[use!.occurrence]!.instruction;
  expect(instruction.kind).toBe(kind === "binary-concat" ? "string.concat" : "call");
  // The assertions above authenticate the discriminator for this test helper.
  return instruction as K extends "binary-concat" ? IrInstrStringConcat : IrInstrCall;
}
function failure(program: PreparedIrProgram, expected: RegExp): void {
  const result = derive(program);
  expect(result).toMatchObject({ kind: "unsupported", code: "body-shape-rejected", stage: "build" });
  if ("demands" in result) throw new Error("unexpected admission");
  expect(result.detail).toMatch(expected);
  expect(result.unitId).toBeTruthy();
  const source = program.inventory.sources.find((row) => row.id === result.location.sourceId);
  expect(source).toBeDefined();
  expect(source!.sourceKey).toBe("entry.ts");
  expect(result.sourceFile).toBe(source!.sourceKey);
  expect(result.location.line).toBeGreaterThan(0);
}
function record(name: string, demands: NativeStringValueDemands, output?: NativeStringOutputRequirements): void {
  writeFileSync(
    `${artifactDirectory}/${name}.json`,
    JSON.stringify(
      {
        sourceSha256: createHash("sha256").update(ORIGINAL).digest("hex"),
        inventory: demands.program.inventory,
        derivedUnits: demands.program.derivedUnits,
        owners: demands.owners.map((owner) => ({ id: owner.unitId, name: owner.programFunction.name })),
        buffers: demands.buffers.map(({ instructions, ...coordinate }) => ({
          ...coordinate,
          length: instructions.length,
        })),
        occurrences: demands.occurrences,
        uses: output?.uses,
        batchArities: output?.batchArities,
      },
      null,
      2,
    ),
  );
}

beforeAll(() => {
  mkdirSync(".tmp", { recursive: true });
  artifactDirectory = mkdtempSync(".tmp/native-string-output-requirements-");
  writeFileSync(`${artifactDirectory}/source.ts`, ORIGINAL);
  for (const gvn of ["off", "on"] as const) {
    const original = prepare(gvn);
    prepared.set(`${gvn}:original`, original);
    const encoded = encodePreparedIrProgram(original);
    writeFileSync(`${artifactDirectory}/${gvn}-prepared.json`, encoded);
    writeFileSync(
      `${artifactDirectory}/${gvn}-prepared-call-counts.json`,
      JSON.stringify(
        {
          semantic: original.ir.functions.map(callCounts),
          projection: original.runtime[0]!.prepared.functions.map(callCounts),
        },
        null,
        2,
      ),
    );
    prepared.set(`${gvn}:decoded`, decodePreparedIrProgram(encoded));
    for (const view of ["original", "decoded"])
      record(`${gvn}-${view}-before`, census(prepared.get(`${gvn}:${view}`)!));
  }
}, 35000);

// Give the fork's IPC task updates a turn between the synchronous graph checks.
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

describe("native string output requirements over the complete prepared family", () => {
  for (const gvn of ["off", "on"] as const)
    for (const view of ["original", "decoded"])
      it.each([false, true])(`authenticates unchanged family gvn=${gvn} ${view} emptyIdentity=%s`, (emptyIdentity) => {
        const program = prepared.get(`${gvn}:${view}`)!;
        const demands = census(program);
        expect(program.inventory.allUnits).toHaveLength(7);
        expect(program.inventory.terminalUnits.map((row) => row.displayName)).toEqual([
          "delay",
          "fetchUser",
          "fetchAllSequential",
          "fetchAllParallel",
          "main",
        ]);
        expect(program.derivedUnits).toHaveLength(11);
        expect(demands.owners).toHaveLength(16);
        expect(demands.buffers).toHaveLength(80);
        // (#7354 L0c) 16 of them are the cells of `delay`'s parameters its closures share, made at entry, and their
        // reads, in `delay` and its inlined copy in fetchUser's async state, in both views.
        // (#3760) 8 of them came with Number counters, for loops up to a `length` that proves no bound.
        expect(demands.occurrences).toHaveLength(240);
        expect(demands.buffers.filter((row) => row.path.length > 0)).toHaveLength(12);
        expect(demands.allocations).toBe(program.allocations);
        expect(new Set(demands.buffers.map((row) => row.root.kind))).toEqual(
          new Set(["block", "async-plan", "async-runtime"]),
        );
        expect(demands.buffers.some((row) => row.path.length > 0)).toBe(true);
        const output = requireOutput(demands, emptyIdentity);
        record(`${gvn}-${view}-${emptyIdentity}-after`, demands, output);
        expect(output.demands).toBe(demands);
        expect(output.options).toEqual({ emptyIdentity });
        expect(output.binaryConcat).toBe(true);
        expect(output.stdout).toBe(true);
        expect(output.batchArities).toEqual([5]);
        expect(output.uses).toHaveLength(8);
        expect(output.uses.filter((row) => row.kind === "binary-concat")).toHaveLength(2);
        expect(output.uses.filter((row) => row.kind === "batched-concat")).toHaveLength(2);
        expect(output.uses.filter((row) => row.kind === "stdout-append")).toHaveLength(4);
        expect(new Set(output.uses.map((row) => row.kind))).toEqual(
          new Set(["binary-concat", "batched-concat", "stdout-append"]),
        );
        expect(new Set(output.uses.map((row) => row.occurrence)).size).toBe(output.uses.length);
        expect(output.uses.map((row) => row.occurrence)).toEqual(
          output.uses.map((row) => row.occurrence).toSorted((a, b) => a - b),
        );
        for (const use of output.uses) {
          const row = demands.occurrences[use.occurrence]!;
          const buffer = demands.buffers[row.bufferIndex]!;
          expect(row.instruction).toBe(buffer.instructions[row.instructionIndex]);
          expect(buffer.view).toBe("projection");
          expect(buffer.root.kind).not.toBe("async-plan");
          expect(Object.isFrozen(use)).toBe(true);
        }
        expect(Object.isFrozen(output)).toBe(true);
        expect(Object.isFrozen(output.options)).toBe(true);
        expect(Object.isFrozen(output.uses)).toBe(true);
        expect(Object.isFrozen(output.batchArities)).toBe(true);
      });

  it.each(["scalar", "startup"])("keeps genuine no-output %s programs empty including initializer owners", (kind) => {
    const files =
      kind === "startup"
        ? // `var`s: on this lane an imported `let` read needs a TDZ check, which refuses the program (#7354 L0c2).
          liveStartupFiles
        : { "./entry.ts": "export function identity(x: number): number { return x + 1; }" };
    const program = prepare("off", files, false);
    if (kind === "startup")
      expect(program.inventory.terminalUnits.filter((unit) => unit.displayName === "<module-init>")).toHaveLength(2);
    const output = requireOutput(census(program));
    expect(output.uses).toEqual([]);
    expect(output.batchArities).toEqual([]);
    expect(output.binaryConcat).toBe(false);
    expect(output.stdout).toBe(false);
    expect(output.demands.owners).toHaveLength(program.inventory.terminalUnits.length + program.derivedUnits.length);
  });

  it("does not impose output SSA validation on unrelated no-output bodies", () => {
    const original = prepare(
      "off",
      { "./entry.ts": "export function identity(x: number): number { return x + 1; }" },
      false,
    );
    const data = editable(original);
    expect(data.positive.uses).toEqual([]);
    for (const fn of [data.program.ir.functions[0]!, data.projection.prepared.functions[0]!]) {
      const result = fn.blocks.flatMap((block) => block.instrs).find((instruction) => instruction.result !== null)!;
      Object.assign(result, { result: fn.params[0]!.value, resultType: { kind: "string" } });
      expect(() => nativeAsyncCallableValueTypes(fn)).toThrow(/conflicting SSA type/);
    }
    expect(requireOutput(census(data.program)).uses).toEqual([]);
  });

  it.each(["missing", "duplicate", "symbol", "signature", "policy"])(
    "rejects a %s selected provider after a positive",
    (mutation) => {
      const data = editable();
      const manifest = data.projection.prepared.manifest;
      const canonical = manifest.providers.find((row) => row.feature === "js.string.concat")!;
      expect(canonical).toBeDefined();
      if (mutation === "missing")
        Object.assign(manifest, { providers: manifest.providers.filter((row) => row !== canonical) });
      if (mutation === "duplicate") Object.assign(manifest, { providers: [...manifest.providers, canonical] });
      if (mutation === "symbol")
        Object.assign(canonical, { implementation: { kind: "runtime-callable", symbol: "__foreign_concat" } });
      if (mutation === "signature") Object.assign(canonical, { signature: { params: [], results: [] } });
      if (mutation === "policy") Object.assign(manifest.policy, { stringConcat: { concat: "host" } });
      expect(() => derive(data.program)).toThrow(/provider|native concatenation/);
    },
  );

  it.each(["missing", "wrong-binding", "same-binding-renamed"])("rejects %s binary provider attachment", (mutation) => {
    const data = editable();
    const instruction = selectedInstruction(data, "binary-concat");
    // Attaches the canonical provider to the original-view peer, and with `projected` to the projection's call too.
    const attach = (target: ReturnType<typeof editable>, projected: boolean) => {
      const id = target.positive.uses.find((row) => row.kind === "binary-concat")!.occurrence;
      const buffer = target.demands.buffers[target.demands.occurrences[id]!.bufferIndex]!;
      const original = target.demands.owners.find((owner) => owner.unitId === buffer.ownerUnitId)!.programFunction;
      const peer = original.blocks[buffer.root.index]!.instrs[target.demands.occurrences[id]!.instructionIndex]!;
      Object.assign(peer, { provider: irIntrinsicFuncRef(IR_STRING_CONCAT_FN) });
      if (projected)
        Object.assign(selectedInstruction(target, "binary-concat"), {
          provider: irIntrinsicFuncRef(IR_STRING_CONCAT_FN),
        });
    };
    if (mutation === "missing") {
      // The attachment on both views is admitted; a separate copy then loses the projection's (#7704: a census
      // freezes its program, so the admitted copy cannot be edited after).
      const attached = editable();
      attach(attached, true);
      requireOutput(census(attached.program));
      attach(data, false);
    }
    if (mutation === "wrong-binding") Object.assign(instruction, { provider: irIntrinsicFuncRef("foreign.concat") });
    if (mutation === "same-binding-renamed")
      Object.assign(instruction, { provider: { ...irIntrinsicFuncRef(IR_STRING_CONCAT_FN), name: "__str_concat" } });
    expect(() => derive(data.program)).toThrow(/attachment|provider/);
  });

  it.each(["arity", "result", "argument"])("refuses canonical batch with wrong logical %s", (mutation) => {
    const data = editable();
    const instruction = selectedInstruction(data, "batched-concat");
    if (mutation === "arity") Object.assign(instruction, { args: instruction.args.slice(1) });
    if (mutation === "result") Object.assign(instruction, { resultType: { kind: "val", val: { kind: "f64" } } });
    if (mutation === "argument") {
      const use = data.positive.uses.find((row) => row.kind === "batched-concat")!;
      const buffer = data.demands.buffers[data.demands.occurrences[use.occurrence]!.bufferIndex]!;
      const fn = data.demands.owners.find((owner) => owner.unitId === buffer.ownerUnitId)!.projectedFunction;
      const numeric = [...nativeAsyncCallableValueTypes(fn)].find(
        ([, type]) => type.kind === "val" && type.val.kind === "f64",
      );
      expect(numeric).toBeDefined();
      Object.assign(instruction, { args: [numeric![0], ...instruction.args.slice(1)] });
    }
    failure(data.program, /native string output call/);
  });

  it("rejects a canonical stdout call carrying a value result", () => {
    const data = editable();
    const instruction = selectedInstruction(data, "stdout-append");
    Object.assign(instruction, { result: instruction.args[0], resultType: { kind: "string" } });
    failure(data.program, /void callable has a result/);
  });

  it("rejects a name-only batch lookalike without granting output ownership", () => {
    const data = editable();
    const instruction = selectedInstruction(data, "batched-concat");
    Object.assign(instruction, { target: { ...irIntrinsicFuncRef("foreign.batch"), name: instruction.target.name } });
    expect(() => derive(data.program)).toThrow(/differs across prepared views/);
  });

  it("reconciles exact operands across views instead of accepting signature equality", () => {
    const data = editable();
    const instruction = selectedInstruction(data, "batched-concat");
    expect(instruction.args[0]).not.toBe(instruction.args[1]);
    Object.assign(instruction, { args: [instruction.args[1], instruction.args[0], ...instruction.args.slice(2)] });
    expect(() => derive(data.program)).toThrow(/instruction differs across prepared views/);
  });

  it.each(["missing", "extra"])("rejects matching views with a %s original owner", (mutation) => {
    const data = editable();
    if (mutation === "missing") {
      Object.assign(data.program.ir, { functions: data.program.ir.functions.slice(1) });
      Object.assign(data.projection.prepared, { functions: data.projection.prepared.functions.slice(1) });
    } else {
      const nonterminal = data.program.inventory.allUnits.find((row) => !row.terminal)!;
      Object.assign(data.program.ir, {
        functions: [...data.program.ir.functions, { ...data.program.ir.functions[0]!, unitId: nonterminal.id }],
      });
      Object.assign(data.projection.prepared, {
        functions: [
          ...data.projection.prepared.functions,
          { ...data.projection.prepared.functions[0]!, unitId: nonterminal.id },
        ],
      });
    }
    expect(() => derive(data.program)).toThrow(/missing or extra original\/derived/);
  });

  it("refuses copied census instructions even when their data is equal", () => {
    const data = editable();
    const detached = {
      ...data.demands,
      occurrences: data.demands.occurrences.map((row) => ({ ...row, instruction: { ...row.instruction } })),
    };
    expect(() => deriveNativeStringOutputRequirements(detached, { emptyIdentity: false })).toThrow(/detached borrowed/);
  });

  it("authenticates exact issued requirements over frozen options", () => {
    const data = editable();
    const demands = census(data.program);
    const output = deriveNativeStringOutputRequirements(demands, frozenFixture({ emptyIdentity: true }));
    if (!("demands" in output)) throw new Error(output.detail);
    assertNativeStringOutputRequirementsCurrent(output);
    expect(() => assertNativeStringOutputRequirementsCurrent({ ...output })).toThrow(/unissued/);
    expect(() => assertNativeStringOutputRequirementsCurrent(data.positive)).not.toThrow();
  });

  it("preserves unknown allocation metadata", () => {
    const data = editable();
    expect(data.program.allocations.metadata.length).toBeGreaterThan(0);
    const row = data.program.allocations.metadata[0]!;
    const payload = { nested: { value: 17 }, explicit: undefined, nan: NaN, negativeZero: -0 };
    Object.assign(row, { entries: [...row.entries, ["test.output.unknown", payload]] });
    const positive = requireOutput(census(data.program));
    expect(positive.demands.allocations).toBe(data.program.allocations);
    expect(row.entries.at(-1)![1]).toBe(payload);
  });

  // #7704: issued requirements are frozen over their census, so a payload, an allocation snapshot or options that can
  // still change after issue break the producers' bottom-up rule; the self-checks refuse them at issue.
  it.each(["payload", "allocations", "options"] as const)("refuses %s that can still change at issue", (part) => {
    const data = editable();
    if (part === "payload") {
      const row = data.program.allocations.metadata[0]!;
      Object.assign(row, { entries: [...row.entries, ["test.output.unknown", { nested: { value: 17 } }]] });
    }
    const demands = part === "options" ? census(data.program) : data.demands;
    const options = part === "options" ? { emptyIdentity: true } : frozenFixture({ emptyIdentity: true });
    expect(() => deriveNativeStringOutputRequirements(demands, options)).toThrow(
      part === "options" ? "can still change at (root).1" : "can still change at (root).program",
    );
  });

  it("retains the located owned-append refusal", () => {
    const data = editable();
    Object.assign(selectedInstruction(data, "binary-concat"), { concatMode: "owned-append" });
    failure(data.program, /owned string concatenation/);
  });

  // (#7354 Str) This pinned the refusal of a source-produced `string.len`. The string value plan joins length (the
  // carrier's length field) and equality now, so they are no output use; the other string operations still refuse
  // through the same branch.
  it("leaves a real source-produced string length to the value plan (no output use)", () => {
    const positive = prepare("off", { "./entry.ts": 'export function value(): string { return "abc"; }' }, false);
    expect(requireOutput(census(positive)).uses).toEqual([]);
    const length = prepare(
      "off",
      { "./entry.ts": "export function value(s: string): number { return s.length; }" },
      false,
      { ...policy, stringLen: { len: "native" } },
    );
    expect(requireOutput(census(length)).uses).toEqual([]);
  });

  it("keeps closed batch arities in first-use order without trusting a name prefix", () => {
    const data = editable();
    const canonical = NATIVE_ASYNC_CALLABLE_DECLARATIONS.find((row) => row.feature === "js.string.concat.many")!;
    const order = [8, 3, 6, 4, 7, 5];
    for (const [view, functions] of [
      ["program", data.program.ir.functions],
      ["projection", data.projection.prepared.functions],
    ] as const) {
      const demands = collectNativeStringValueDemands(data.program, data.projection);
      const buffers = demands.buffers.filter(
        (buffer) => buffer.view === view && buffer.root.kind === "block" && buffer.path.length === 0,
      );
      let inserted = false;
      for (const buffer of buffers) {
        const index = buffer.instructions.findIndex(
          (instruction) =>
            instruction.kind === "call" && JSON.stringify(instruction.target) === JSON.stringify(canonical.ref),
        );
        if (index < 0 || inserted) continue;
        const original = buffer.instructions[index]!;
        if (original.kind !== "call") throw new Error("missing genuine batch call");
        const fn = functions.find((candidate) => candidate.unitId === buffer.ownerUnitId)!;
        const block = fn.blocks[buffer.root.index]!;
        const expanded: IrInstr[] = order.map((arity) => ({
          ...original,
          target: irIntrinsicFuncRef(irStringConcatManySymbol(arity)),
          args: Array.from({ length: arity }, (_, i) => original.args[i % original.args.length]!),
        }));
        Object.assign(block, {
          instrs: [...block.instrs.slice(0, index), ...expanded, ...block.instrs.slice(index + 1)],
        });
        inserted = true;
      }
      expect(inserted).toBe(true);
    }
    const selected = requireOutput(census(data.program));
    expect(selected.batchArities).toEqual(order);
    expect(selected.binaryConcat).toBe(true);
  });
});
