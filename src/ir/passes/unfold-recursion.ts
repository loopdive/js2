// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9381) A small function that calls itself takes copies of its own body in the place of these calls, a few levels
 * deep: most of the time of `fib` is the call itself, not the addition. One call then does the work of several, so the
 * recursion also needs fewer frames, which makes up for the copies' values in each of them.
 */
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { functionContents } from "../analysis/function-contents.js";
import { hasNestedBuffers } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrCall } from "../core/nodes.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { countInstrs, inlineBody, inlineIntoFunction } from "./inline-small.js";

/** The operations of the greatest body worth it; the constants and the calls it makes are few in one so small. */
const MAX_OPERATIONS = 16;
/** The instructions, constants included, that no copy may push the function past. */
const MAX_UNFOLDED_INSTRS = 160;

/**
 * `fn` with up to `levels` levels of its calls of itself unfolded. `startsAgain` tells whether an instruction can lead
 * back to `fn`: if one does so by way of another function, a copy saves no frame there and only makes each larger.
 */
export function unfoldRecursion(
  fn: IrFunction,
  levels: number,
  startsAgain: (instr: IrInstr) => boolean,
  registry: AllocSiteRegistry,
): IrFunction {
  const callsItself = (instr: IrInstr): boolean =>
    instr.kind === "call" && instr.target.binding.kind === "unit" && instr.target.binding.unitId === fn.unitId;
  const leadsBackThroughOthers = (instr: IrInstr): boolean =>
    !callsItself(instr) && !hasNestedBuffers(instr) && startsAgain(instr);
  // A body restored after inlining may have no packed form. Ask the same call
  // inventory as the inliner before building columns for the recursive cases.
  if (
    levels <= 0 ||
    fn.asyncPlan ||
    !functionContents(fn).ofKind("call").some(callsItself) ||
    hasCountedStringAppend(fn)
  )
    return fn;
  const body = inlineBody(fn, 1, MAX_OPERATIONS, true);
  if (!body || body.hasLoop || body.returnValue === undefined || countInstrs(fn, leadsBackThroughOthers) > 0) return fn;
  const itself = new Map([[fn.unitId, fn]]);
  const sites = { isHot: () => true, isRare: () => true, bodiesOf: () => [body], foldOf: () => undefined };
  const replacedCalls: IrInstrCall[] = [];
  let unfolded = fn;
  for (let level = 0; level < levels; level++) {
    // Part of a level would leave some paths with deeper copies than others.
    if (countInstrs(unfolded) + countInstrs(unfolded, callsItself) * body.size > MAX_UNFOLDED_INSTRS) break;
    const next = inlineIntoFunction(unfolded, false, itself, sites, replacedCalls, registry);
    if (next === unfolded) break;
    unfolded = next;
  }
  // Only now: every level copies the calls of `fn` itself, and a copy forks their sites.
  for (const call of replacedCalls) retireAllocsIn(call, registry);
  return unfolded;
}
