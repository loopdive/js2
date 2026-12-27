// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9668) A program prepared for WasmGC can be lowered for linear memory too. It then lacks the steps that only a
 * preparation for linear memory takes. This tells which of them would have changed it.
 */
import type { IrFunction } from "../core/nodes.js";
import { searchInRuns } from "../passes/search-in-runs.js";
import { widenLoops } from "../passes/widen-loops.js";
import type { FunctionPassChoices } from "./function-passes.js";

export type LinearOnlyStep = "wide loops" | "searches in runs" | "temporary objects";
export type TellLinearOnlyStep = (step: LinearOnlyStep) => void;

/** Which steps over loops a program for linear memory takes. One for WasmGC takes none of them. */
export type LinearLoopSteps = Pick<FunctionPassChoices, "widensLoops" | "searchesInRuns">;

/** `fn` is as `afterInlining` gets it. What that does between the two steps leaves the loops that they look for alone. */
export function tellLinearOnlyLoops(fn: IrFunction, steps: LinearLoopSteps, tell: TellLinearOnlyStep): void {
  if (steps.widensLoops && widenLoops(fn) !== fn) tell("wide loops");
  if (steps.searchesInRuns && searchInRuns(fn) !== fn) tell("searches in runs");
}
