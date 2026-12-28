// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { compileRegExpLiteralTable } from "../../regexp-compiler/literal-table.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import {
  forEachInstrDeep,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrModule,
  type IrValueId,
} from "../core/nodes.js";
import type { PreparedCallHeat } from "../analysis/prepared-call-plan.js";
import { admitTypedIrProgramInput, ownTypedIrProgramOptions } from "../program/input.js";
import type { TypedIrProgramInput, TypedIrProgramOptions } from "../program/input-contracts.js";
import { createGvnCounters, type GvnCounters } from "../passes/gvn-core.js";
import type { TellLinearOnlyStep } from "./linear-only-steps.js";
import { optimizePreparedIrProgramIr } from "./program-middleend-ir.js";
import { prepareIrProgramAbiEntries, preparedIrDraftAbiLookup } from "./program-abi-contracts.js";
import { assertPreparedIrProgramPopulation } from "../program-population.js";
import { prepareIrProgramRuntimeCallables } from "../program-runtime-abi.js";
import { prepareWholeProgramAsyncFunctions, prepareWholeProgramRuntimeManifest } from "./runtime-program-producers.js";
import { irProgramRuntimeDemands } from "../program-runtime-demands.js";
import { assertPreparedIrProgram } from "../program-validation.js";
import { assertIrRuntimeSupport, demandedIrRuntimeSupport } from "../program/runtime-support.js";
import { analyzeIrRuntimeSupportAllocations } from "../program-allocations.js";
import {
  freezePreparedIrValue,
  freezePreparedIrRuntimeValue,
  preparedIrDataMismatch,
  preparedIrReadonlyMap,
} from "../program/data.js";
import { recordVerifiedRegExpLiteralTable, regExpLiteralConstructor } from "../program/regexp-literal-support.js";
import { recordIssuedTypedIrProgram } from "../program/settled-verdict.js";
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import { validatePreparedStage } from "../program/prepared-validator.js";
import type {
  IrProgramPreparationResult,
  PreparedIrProgram,
  PreparedIrProgramRuntimeProjection,
} from "../program/prepared-contracts.js";

function assertCounters(counters: GvnCounters): void {
  const keys = ["functions", "merged", "poisoned"];
  if (
    !counters ||
    Object.getPrototypeOf(counters) !== null ||
    !Object.isSealed(counters) ||
    Reflect.ownKeys(counters).length !== keys.length ||
    keys.some((key) => {
      const property = Object.getOwnPropertyDescriptor(counters, key);
      return (
        !property ||
        !("value" in property) ||
        !property.writable ||
        !Number.isSafeInteger(property.value) ||
        property.value < 0
      );
    })
  )
    throw new PreparedIrProgramInvariantError("invalid-prepared-data", "invalid preparation diagnostic counters");
}

/**
 * Prepare `source` without changing it, but for `ownsFunctions`; no frontend, environment, legacy telemetry or
 * observation. Uses the internal input contract on TypedIrProgramInput; this
 * does not relax compiler handling of invalid or adversarial JavaScript source.
 */
export function prepareTypedIrProgram(
  source: TypedIrProgramInput,
  options: TypedIrProgramOptions,
  counters: GvnCounters = createGvnCounters(),
  inlineHeat?: PreparedCallHeat,
  /** Only the whole-program caller supplies this for its private packet. Freezing alone never transfers ownership. */
  adoptIr?: (ir: IrModule) => void,
  tellLinearOnlyStep?: TellLinearOnlyStep,
): IrProgramPreparationResult {
  assertCounters(counters);
  const resolved = ownTypedIrProgramOptions(options);
  const allocations = admitTypedIrProgramInput(source);
  assertPreparedIrProgramPopulation(source);
  assertIrRuntimeSupport(source, source.runtimeSupport);
  if (
    source.runtimeSupport !== undefined &&
    [resolved.policy, ...resolved.runtimePolicies].some((policy) => policy.target !== "standalone")
  )
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "formatter runtime support requires the standalone target for every selected policy",
    );
  const draft = prepareDraft(source, resolved, allocations);
  if (draft.kind !== "draft") return draft;
  const { transformed, transformedRuntime } = draft;
  const optimized = optimizePreparedIrProgramIr(
    {
      inventory: transformed.inventory,
      ir: transformed.ir,
      derivedUnits: transformed.derivedUnits,
      abi: preparedIrDraftAbiLookup(prepareIrProgramAbiEntries(transformed, transformedRuntime.declarations)),
      policy: resolved.policy,
      wholeRuntime: resolved.wholeRuntime,
    },
    allocations,
    resolved.controls,
    counters,
    resolved.runtimePolicies,
    inlineHeat,
    adoptIr &&
      ((functions) => {
        // The optimizer has its own list. Retire our two private references to the frozen inputs.
        transformed.ir.functions = functions;
        adoptIr(transformed.ir);
      }),
    tellLinearOnlyStep,
  );
  const runtimeSupport =
    source.runtimeSupport && demandedIrRuntimeSupport(source.runtimeSupport, optimized.ir.functions, source.inventory);
  const finalSource = { ...source, ...optimized, runtimeSupport };
  assertIrRuntimeSupport({ ...finalSource, allocations: allocations.snapshot() }, runtimeSupport, "optimized");
  analyzeIrRuntimeSupportAllocations(runtimeSupport, allocations, resolved.controls);
  const finalRuntime = prepareIrProgramRuntimeCallables(finalSource);
  if (finalRuntime.kind !== "prepared") return finalRuntime;
  const entries = prepareIrProgramAbiEntries(finalSource, finalRuntime.declarations);
  // Freeze semantic data BEFORE runtime attachments authenticate exact identities.
  // Attached objects must never be cloned after authentication.
  // A copy of the functions holds a type once per instruction that names it, beside the functions it was made of.
  if (resolved.ownsFunctions) freezePreparedIrRuntimeValue(optimized.ir.functions);
  const semantic = freezePreparedIrValue({
    inventory: source.inventory,
    ...optimized,
    abi: { entries },
    startup: source.startup,
    ...(source.sourceMap === undefined ? {} : { sourceMap: source.sourceMap }),
    ...(runtimeSupport === undefined ? {} : { runtimeSupport }),
    allocations: allocations.snapshot(),
  }) as Pick<
    PreparedIrProgram,
    "inventory" | "ir" | "derivedUnits" | "abi" | "startup" | "allocations" | "runtimeSupport" | "sourceMap"
  >;
  const table = semantic.runtimeSupport?.regexpLiterals;
  if (table) {
    const canonical = compileRegExpLiteralTable(table.selectors.map((selector) => table.rows[selector]!));
    if (preparedIrDataMismatch(canonical, table) !== undefined)
      throw new PreparedIrProgramInvariantError("invalid-prepared-data", "regexp literal support: stale literal table");
    recordVerifiedRegExpLiteralTable(table, semantic.ir.functions);
  }
  const runtime: PreparedIrProgramRuntimeProjection[] = [];
  const demands = new Map(semantic.ir.functions.map((fn) => [fn.unitId, irProgramRuntimeDemands(fn)]));
  for (const policy of resolved.runtimePolicies) {
    const projection = prepareWholeProgramRuntimeManifest({
      ...semantic,
      abi: preparedIrDraftAbiLookup(semantic.abi.entries),
      policy,
      demands,
    });
    if (projection.kind !== "prepared") return projection;
    freezePreparedIrRuntimeValue(projection.runtime, semantic.ir);
    runtime.push(Object.freeze({ backend: policy.backend, target: policy.target, prepared: projection.runtime }));
  }
  const program: PreparedIrProgram = Object.freeze({
    schema: "prepared-ir-program-v1",
    ...semantic,
    units: preparedIrReadonlyMap(semantic.inventory.terminalUnits.map((unit) => [unit.id, unit])),
    ...(resolved.wholeRuntime ? { wholeRuntime: true as const } : {}),
    ...(resolved.askedKeys ? { askedKeys: resolved.askedKeys } : {}),
    runtime: Object.freeze(runtime),
    reconciliation: "complete",
    sealed: true,
  });
  validatePreparedStage("prepared program", () =>
    assertPreparedIrProgram(program, { verifyDominanceNaive: resolved.controls.verifyDominanceNaive }),
  );
  recordIssuedTypedIrProgram(program);
  return { kind: "prepared", program };
}

/** The frozen async result and the original ABI are only needed while making the draft. */
function prepareDraft(source: TypedIrProgramInput, resolved: TypedIrProgramOptions, allocations: AllocSiteRegistry) {
  const initialRuntime = prepareIrProgramRuntimeCallables(source);
  if (initialRuntime.kind !== "prepared") return initialRuntime;
  const initialEntries = prepareIrProgramAbiEntries(source, initialRuntime.declarations);
  const async = prepareWholeProgramAsyncFunctions(
    {
      inventory: source.inventory,
      ir: source.ir,
      derivedUnits: source.derivedUnits,
      abi: preparedIrDraftAbiLookup(initialEntries),
      policy: resolved.policy,
    },
    allocations,
  );
  if (async.kind !== "prepared") return async;
  const transformed = { ...source, ir: { ...source.ir, functions: async.functions }, derivedUnits: async.derivedUnits };
  const transformedRuntime = prepareIrProgramRuntimeCallables(transformed);
  if (transformedRuntime.kind !== "prepared") return transformedRuntime;
  return { kind: "draft" as const, transformed, transformedRuntime };
}

const i32 = { kind: "val", val: { kind: "i32" } } as const;

/** Compile exact used literals once, then replace the source form with its ordinary realm call. */
export function realizeRegExpLiteralCalls(functions: readonly IrFunction[], allocations: AllocSiteRegistry) {
  const uses: { fn: IrFunction; instruction: Extract<IrInstr, { kind: "extern.regex" }> }[] = [];
  for (const fn of functions) {
    for (const block of fn.blocks) {
      for (const root of block.instrs) {
        forEachInstrDeep(root, (instruction) => {
          if (instruction.kind === "extern.regex" && instruction.provider === undefined) uses.push({ fn, instruction });
        });
      }
    }
  }
  if (!uses.length) return { kind: "unchanged" as const, functions };
  const table = compileRegExpLiteralTable(uses.map(({ instruction }) => instruction));
  if (table.kind === "unsupported") return { ...table, fn: uses[table.occurrence]!.fn };
  const byInstruction = new Map(uses.map(({ instruction }, index) => [instruction, table.selectors[index]!]));
  const needsRewrite = new Set(uses.map(({ fn }) => fn));
  return {
    kind: "prepared" as const,
    table,
    functions: functions.map((fn) => {
      if (!needsRewrite.has(fn)) return fn;
      let valueCount = fn.valueCount;
      const lower = (instructions: readonly IrInstr[]): readonly IrInstr[] =>
        instructions.flatMap((instruction): IrInstr[] => {
          if (instruction.kind !== "extern.regex" || !byInstruction.has(instruction))
            return [mapNestedBuffers(instruction, lower)];
          const selector = valueCount++ as IrValueId;
          if (instruction.alloc !== undefined) allocations.retire(instruction.alloc);
          return [
            {
              kind: "const",
              value: { kind: "i32", value: byInstruction.get(instruction)! },
              result: selector,
              resultType: i32,
            },
            {
              kind: "call",
              target: regExpLiteralConstructor(instruction),
              result: instruction.result,
              resultType: instruction.resultType,
              args: [selector],
            },
          ];
        });
      return { ...fn, blocks: fn.blocks.map((block) => ({ ...block, instrs: lower(block.instrs) })), valueCount };
    }),
  };
}
