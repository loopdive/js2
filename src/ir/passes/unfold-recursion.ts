// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9381) A small function that calls itself takes copies of its own body in the place of these calls, a few levels
 * deep: most of the time of `fib` is the call itself, not the addition. One call then does the work of several, so the
 * recursion also needs fewer frames, which makes up for the copies' values in each of them.
 */
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { IrFunction, IrInstr, IrInstrCall } from "../core/nodes.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { countInstrs, inlineBody, inlineIntoFunction } from "./inline-small.js";

/** The operations of the greatest body worth it; the constants and the calls it makes are few in one so small. */
const MAX_OPERATIONS = 16;
/** The instructions, constants included, that no copy may push the function past. */
const MAX_UNFOLDED_INSTRS = 160;

/** `fn` with up to `levels` levels of its calls of itself unfolded. */
export function unfoldRecursion(fn: IrFunction, levels: number, registry: AllocSiteRegistry): IrFunction {
  const callsItself = (instr: IrInstr): boolean =>
    instr.kind === "call" && instr.target.binding.kind === "unit" && instr.target.binding.unitId === fn.unitId;
  const calls = countInstrs(fn, callsItself);
  if (levels === 0 || calls === 0 || hasCountedStringAppend(fn)) return fn;
  const body = inlineBody(fn, MAX_OPERATIONS, true);
  if (!body) return fn;
  const itself = new Map([[fn.unitId, fn]]);
  const sites = { isHot: () => false, bodyOf: () => body, foldOf: () => undefined };
  let unfolded = fn;
  for (let level = 0; level < levels; level++) {
    if (countInstrs(unfolded) + countInstrs(unfolded, callsItself) * body.size > MAX_UNFOLDED_INSTRS) break;
    const replacedCalls: IrInstrCall[] = [];
    const next = inlineIntoFunction(unfolded, false, itself, sites, replacedCalls, registry);
    for (const call of replacedCalls) retireAllocsIn(call, registry);
    if (next === unfolded) break;
    unfolded = next;
  }
  return unfolded;
}
