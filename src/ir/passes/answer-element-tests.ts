// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10685) Asks once in front of a loop whether the arrays have the elements that its passes touch:
 *
 *     if (isWhole(n) && … && n <= a.length && n <= b.length && a !== b)
 *       for (let i = 0; i < n; i++) b[i] = a[i] * 2;                 // no test, so vectors and threads can have it
 *     else for (let i = 0; i < n; i++) if (i < b.length) b[i] = …;   // the old loop
 *
 * `element-tests.ts` says what to ask. The first loop is marked, so that the passes behind this one know what it did.
 */
import type { SlotFacts } from "../analysis/affine-index.js";
import { elementTestsOf } from "../analysis/element-tests.js";
import { CopyBudget, valuesReadOutside, labelsSetIn, sizeOf } from "../analysis/loop-copies.js";
import { instructionsOf } from "../analysis/loop-constants.js";
import { type NumberFunctions, numberFunctionsOf } from "../analysis/number-functions.js";
import { type IrLoop, isIrLoop, slotSsaOf } from "../analysis/slot-ssa.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { forEachNestedBuffer, type IrFunction, type IrInstr, type IrType, type IrValueId } from "../core/nodes.js";
import { type CheckedLoop, withChecks } from "./checked-loop-copies.js";
import { EntryCheck } from "./entry-check.js";
import { countInstrs } from "./inline-small.js";

/** `functions` with a second copy of the loops whose tests a check can answer. */
export function answerElementTests(
  functions: readonly IrFunction[],
  allocations: AllocSiteRegistry,
): readonly IrFunction[] {
  const costOfCall = numberFunctionsOf(functions);
  return functions.map((fn) => {
    const ssa = countInstrs(fn, isIrLoop) > 0 ? slotSsaOf(fn) : undefined;
    if (!ssa) return fn;
    const facts: SlotFacts = { defs: definitionsOf(fn), ssa };
    const types = irValueTypes(fn);
    const budget = new CopyBudget();
    const chosen: CheckedLoop[] = [];
    /** Outer loops first: one check for all loops in them is the least work. */
    const visit = (buffer: readonly IrInstr[]): void => {
      for (const instr of buffer) {
        const checked = isIrLoop(instr) ? checkedLoop(fn, instr, facts, types, costOfCall) : undefined;
        if (checked && budget.take(sizeOf(instr))) chosen.push(checked);
        else forEachNestedBuffer(instr, visit);
      }
    };
    for (const { instrs } of fn.blocks) visit(instrs);
    return chosen.length > 0 ? withChecks(fn, chosen, allocations) : fn;
  });
}

/** `loop` with its check, if one answers its tests and nothing behind the loop reads what only one copy would compute. */
function checkedLoop(
  fn: IrFunction,
  loop: IrLoop,
  facts: SlotFacts,
  types: ReadonlyMap<IrValueId, IrType>,
  costOfCall: NumberFunctions,
): CheckedLoop | undefined {
  const found = elementTestsOf(loop, facts, types, costOfCall);
  const inside = instructionsOf(loop);
  if (!found || valuesReadOutside(fn, inside).length > 0) return undefined;
  return {
    loop,
    // The check has no bounds to convert and moves nothing in front of the loop.
    unproven: { bounds: [], computations: [], counters: new Map() },
    variables: new Map(),
    labels: labelsSetIn(inside),
    checked: found.loops,
    check: (_bounds, _loop, values, out) => {
      const check = new EntryCheck(loop, found, facts.defs, values);
      const cond = check.allHold(check.numbers(out), out);
      const holds = values.constantWord(1, loop, out);
      return { cond, replaced: new Map([...found.tests].map((test) => [test, holds])) };
    },
  };
}
