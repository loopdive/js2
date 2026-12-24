// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { PreparedCallFrequency } from "./prepared-call-frequency.js";

export interface PreparedTrialCost {
  /** Raw code growth charged before any speculative fold. */
  readonly codeSize: number;
  /** Approximate work per target hit, in local IR operations. */
  readonly baselineWork: number;
  readonly remainingWork: number;
  readonly savedBoundary: number;
  readonly integerFolds: number;
  readonly reusedReceiverChecks: number;
  readonly reusedDescriptorReads: number;
  readonly reusedFieldValues: number;
  /** Scores are only comparable within the measured or the static group. */
  readonly priority: number;
}

/** Cost guesses do not authorize any fold. Prove the actual edge and rerun
 * the ordinary IR or Wasm checks before materializing a candidate. */
export function preparedTrialCost(
  kind: "unit" | "guarded",
  codeSize: number,
  bodyWork: number,
  extraFolds: number,
  receiverCheck: boolean,
  descriptorReads: number,
  fieldValues: number,
  frequency: PreparedCallFrequency,
): PreparedTrialCost {
  const savedBoundary = kind === "guarded" ? 2 : 1;
  const integerFolds = Math.min(extraFolds, codeSize);
  const reusedReceiverChecks = Number(receiverCheck);
  const reusedDescriptorReads = Math.min(descriptorReads, 4);
  const reusedFieldValues = Math.min(fieldValues, 4 - reusedDescriptorReads);
  const estimatedBodySavings = Math.min(
    bodyWork,
    integerFolds + reusedReceiverChecks + reusedDescriptorReads + reusedFieldValues,
  );
  const baselineWork = bodyWork + savedBoundary;
  const remainingWork = bodyWork - estimatedBodySavings;
  const hits = frequency.measured ?? frequency.estimated;
  return {
    codeSize,
    baselineWork,
    remainingWork,
    integerFolds,
    reusedReceiverChecks,
    reusedDescriptorReads,
    reusedFieldValues,
    savedBoundary,
    priority: (hits * (baselineWork - remainingWork)) / Math.max(1, codeSize),
  };
}
