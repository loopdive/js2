// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  prepareIrProgramSources,
  captureTypedIrProgramInput,
  type IrProgramSourceInput,
  type IrProgramSourcePreparation,
} from "./program-source.js";
import { resolveIrPreparationControlsFromEnv } from "./program-middleend.js";
import { createGvnCounters } from "../passes/gvn-core.js";
import { recordLegacyGvnCountersOnce } from "../passes/gvn.js";
import { prepareTypedIrProgram, realizeRegExpLiteralCalls } from "./program-prepare-ir.js";
import { preparedIrDataMismatch } from "../program/data.js";
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import type { VirtualLocation } from "../../shared/contracts/virtual-filename.js";
import type { IrProgramPreparationResult } from "../program/prepared-contracts.js";
import { watchedProgram } from "./watched-program.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { observePreparedIrProgram } from "./program-observation.js";
import type { RuntimeManifestPolicy } from "../runtime-manifest.js";
import { prepareNumberFormatRuntimeSupport } from "../../frontend/builtins/prepare-number-format.js";
import { locatedFailure } from "../program/owner.js";
import { buildChoices } from "../../shared/contracts/build-preference.js";
import { readCallProfile, type CallTargetProfile } from "../../shared/contracts/prepared-call-profile.js";
import { askedKeys } from "../realm/asked-keys.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import type { PreparedCallHeat } from "../analysis/prepared-call-plan.js";
import { isLargeProgram } from "../realm-library/program-parts.js";
import type { ForgetsTypes } from "../../shared/found-types.js";
import type { ts } from "../../ts-api.js";

export interface IrWholeProgramPreparationInput extends IrProgramSourceInput {
  readonly checker: ts.TypeChecker & Partial<ForgetsTypes>;
  /** Guest paths indexed by the checker name. Never derived from a normalized host path. */
  readonly virtualFilenames?: ReadonlyMap<string, VirtualLocation>;
  /** Internal resolved projection requests; all consume the same semantic module. */
  readonly runtimePolicies?: readonly RuntimeManifestPolicy[];
  readonly inlineProfile?: {
    readonly profile: CallTargetProfile;
    readonly hashesByFile: ReadonlyMap<string, string>;
  };
}

/** One complete preparation before any backend has permission to allocate or emit. */
export function prepareWholeIrProgram(input: IrWholeProgramPreparationInput): IrProgramPreparationResult {
  const request = lowerProgram(input);
  if (request.kind !== "lowered") return request;
  const { typed, policies, controls, counters, inlineHeat } = request;
  const keys = askedKeys(input.sourceFiles, checkerOracleOf(input.checker), input.checker);
  // (#10704) A retry of a small program on the same checker, and its declarations, still ask for types.
  if (isLargeProgram(input.sourceFiles)) input.checker.forgetTypes?.();
  let result: IrProgramPreparationResult;
  try {
    result = prepareTypedIrProgram(
      typed,
      {
        policy: input.policy,
        runtimePolicies: policies,
        controls,
        wholeRuntime: input.libraryRole && true,
        askedKeys: keys,
        ownsFunctions: true,
      },
      counters,
      inlineHeat,
      (ir) => {
        typed.ir = ir;
      },
      input.tellLinearOnlyStep,
      preparedValidationEnabled() ? undefined : watchedProgram,
    );
  } finally {
    recordLegacyGvnCountersOnce(counters);
  }
  if (result.kind === "prepared")
    observePreparedIrProgram({
      phase: "prepared",
      program: result.program,
      backend: input.policy.backend,
      target: input.policy.target,
    });
  return result;
}

/** End the lowering frame before optimization. A joined source or regex table may share the original bodies. */
function lowerProgram(input: IrWholeProgramPreparationInput) {
  const policies = input.runtimePolicies ?? [input.policy];
  const keys = new Set(policies.map((policy) => `${policy.backend}:${policy.target}`));
  if (
    keys.size !== policies.length ||
    !policies.some((policy) => preparedIrDataMismatch(policy, input.policy) === undefined)
  ) {
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "runtime policies duplicate a backend/target pair or omit the source preparation policy",
    );
  }
  if (input.promiseDelayProjection === "standalone-native" && policies.some((policy) => policy.target !== "standalone"))
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "native Promise-delay source projection cannot request a runtime projection outside the standalone target",
    );
  if (input.asyncFamilyProjection === "standalone-native" && policies.some((policy) => policy.target !== "standalone"))
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "native async family source projection cannot request a runtime projection outside the standalone target",
    );
  if (
    input.nativeStringValueProjection === "standalone-native" &&
    policies.some((policy) => policy.target !== "standalone")
  )
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "native string-value source projection cannot request a runtime projection outside the standalone target",
    );
  if (
    input.nativeStringOutputProjection === "standalone-native" &&
    policies.some((policy) => policy.target !== "standalone")
  )
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "native string output projection cannot request a runtime projection outside the standalone target",
    );
  const sources = prepareIrProgramSources(input);
  if (sources.kind !== "prepared") return sources;
  const source = input.joinSources?.join(sources) ?? sources;
  const regexp =
    input.policy.target === "standalone" && input.policy.stringConst?.storage === "native"
      ? realizeRegExpLiteralCalls(source.ir.functions, source.allocations)
      : undefined;
  if (regexp?.kind === "unsupported")
    return locatedFailure(source, regexp.fn.unitId!, {
      kind: "unsupported",
      code: "regexp-constructor-unsupported",
      stage: "build",
      detail: regexp.detail,
    });
  const withRegexp =
    regexp?.kind === "prepared" ? { ...source, ir: { ...source.ir, functions: regexp.functions } } : source;
  const formatter = prepareNumberFormatRuntimeSupport(withRegexp, input.policy);
  const runtimeSupport =
    regexp?.kind === "prepared"
      ? { schema: "ir-runtime-support-v1" as const, batches: formatter?.batches ?? [], regexpLiterals: regexp.table }
      : formatter;
  if (runtimeSupport !== undefined && policies.some((policy) => policy.target !== "standalone"))
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "formatter runtime support cannot request a runtime projection outside the standalone target",
    );
  const typed = captureTypedIrProgramInput(withRegexp, runtimeSupport);
  const controls = { ...resolveIrPreparationControlsFromEnv(), ...buildChoices(input) };
  const counters = createGvnCounters();
  let inlineHeat: PreparedCallHeat | undefined;
  if (
    input.inlineProfile &&
    policies.length === 1 &&
    input.policy.backend === "wasmgc" &&
    input.policy.target === "standalone"
  ) {
    const { profile, hashesByFile } = input.inlineProfile;
    const hashes = new Map(typed.inventory.sources.map((row) => [row.id, hashesByFile.get(row.originalFileName)]));
    const sites = new Map(
      [...typed.inventory.allUnits, ...typed.derivedUnits].flatMap((unit) => {
        const sourceSha256 = hashes.get(unit.sourceId);
        return sourceSha256 === undefined ? [] : [[unit.id, { sourceId: unit.sourceId, sourceSha256 }] as const];
      }),
    );
    const rows = readCallProfile(profile, sites, "unit");
    if (rows.size)
      inlineHeat = (caller, call, target) =>
        call.result === null ? 0 : (rows.get(caller.unitId)?.get(call.result)?.get(target.unitId) ?? 0);
  }
  // Only this fresh packet may exchange its IR reference. Never write to a source module or one of its lists.
  return { kind: "lowered" as const, typed: { ...typed }, policies, controls, counters, inlineHeat };
}
