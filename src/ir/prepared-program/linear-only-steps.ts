// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9668) A program prepared for WasmGC can be lowered for linear memory too. It then lacks the steps that only a
 * preparation for linear memory takes. This tells which of them would have changed it.
 */
import type { IrFunction } from "../core/nodes.js";
import { searchInRuns } from "../passes/search-in-runs.js";
import { widenLoops } from "../passes/widen-loops.js";

export type LinearOnlyStep = "wide loops" | "searches in runs" | "temporary objects";
export type TellLinearOnlyStep = (step: LinearOnlyStep) => void;

/** `fn` is as the last passes over loops get it. */
export function tellLinearOnlyLoops(fn: IrFunction, tell: TellLinearOnlyStep): void {
  if (widenLoops(fn) !== fn) tell("wide loops");
  if (searchInRuns(fn) !== fn) tell("searches in runs");
}
