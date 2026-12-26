// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Runs a loop in one of two copies, by a check of its bounds in front of it (#9659, ADR-0023 B):
 *
 *     for (; i < n; i++) sum += list[i];
 *       →   if (abs(n) <= 2 ** 30) for (; i < n; i++) …   // the ranges prove that i is an int32
 *           else for (; i < n; i++) …                     // a greater bound, or NaN
 *
 * Both copies compute with f64: `narrowIntegers` picks the words afterwards, for each slot. So the first copy has slots of
 * its own. The ranges also decide here, by a trial, whether that saves a conversion of a counter. A loop where it does not
 * stays as it is.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { MAX_CHECKED_BOUND } from "../analysis/counter-bounds.js";
import { loopVariablesOf } from "../analysis/loop-variables.js";
import { isIrLoop, slotSsaOf, type IrLoop, type SlotSsa } from "../analysis/slot-ssa.js";
import { savedConversions, unprovenBoundsOf, type UnprovenBounds } from "../analysis/unproven-bounds.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { labelRangeOf } from "../core/labels.js";
import { countInstrs, sizeOf } from "../core/node-questions.js";
import {
  flatMapArray,
  forEachNestedBuffer,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIfStmt,
  type IrValueId,
} from "../core/nodes.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { copyOf, isUsedOutside, leavesThroughFinally, withOwnVariables } from "./loop-copies.js";
import { NewValues } from "./new-values.js";

/** The instructions of the greatest loop, or nest of loops, that is copied, and of all of them in one function. */
const MAX_LOOP_INSTRS = 300;
const MAX_COPIED_INSTRS = 400;
/** Each trial goes through the whole function. */
const MAX_TRIALS = 8;

type RangesOf = (fn: IrFunction) => IntegerRanges;

/** `fn` with a second copy of the loops that gain an int32 index by a check. */
export function checkLoopBounds(
  fn: IrFunction,
  rangesOf: RangesOf,
  allocations: AllocSiteRegistry | undefined,
): IrFunction {
  // A counted string append is planned for one place in the function.
  if (countInstrs(fn, isIrLoop) === 0 || hasCountedStringAppend(fn)) return fn;
  const ranges = rangesOf(fn);
  const ssa = slotSsaOf(fn, ranges.defs);
  return ssa ? new LoopChecks(fn, ranges, ssa, rangesOf, allocations).apply() : fn;
}

class LoopChecks {
  private checked: IrFunction;
  private room = MAX_COPIED_INSTRS;
  private trials = MAX_TRIALS;

  constructor(
    private readonly fn: IrFunction,
    private readonly ranges: IntegerRanges,
    private readonly ssa: SlotSsa,
    private readonly rangesOf: RangesOf,
    private readonly allocations: AllocSiteRegistry | undefined,
  ) {
    this.checked = fn;
  }

  apply(): IrFunction {
    for (const { instrs } of this.fn.blocks) for (const instr of instrs) this.visit(instr, false);
    return this.checked;
  }

  /**
   * Copies `instr`, or loops in it, and answers whether it did. The outermost loop that a check serves in full is copied
   * with all loops in it. Otherwise one in it runs more often, and so goes first.
   */
  private visit(instr: IrInstr, isInTry: boolean): boolean {
    const unproven = isIrLoop(instr) ? unprovenBoundsOf(instr, this.ranges) : undefined;
    const attempt = unproven && this.attempt(instr as IrLoop, unproven, isInTry);
    if (attempt && attempt.saved === unproven!.conversions.length) return this.keep(attempt);
    let isCopied = false;
    forEachNestedBuffer(instr, (buffer) => {
      for (const nested of buffer) isCopied = this.visit(nested, isInTry || instr.kind === "try") || isCopied;
    });
    // Without a copy since, `attempt` still is the function with one more.
    return isCopied || (!!attempt && attempt.saved > 0 && this.keep(attempt));
  }

  /** The function with a check of `loop`, and how many of its conversions that saves. */
  private attempt(loop: IrLoop, unproven: UnprovenBounds, isInTry: boolean) {
    const size = sizeOf(loop);
    if (this.trials === 0 || size > Math.min(this.room, MAX_LOOP_INSTRS)) return undefined;
    const fn = this.withCheck(loop, unproven, isInTry);
    if (!fn) return undefined;
    this.trials--;
    return { fn, size, saved: savedConversions(unproven, this.rangesOf(fn)) };
  }

  private keep({ fn, size }: { readonly fn: IrFunction; readonly size: number }): true {
    this.checked = fn;
    this.room -= size;
    return true;
  }

  /** The function with `loop` in two copies. The first one, behind the check, keeps the values of the loop. */
  private withCheck(loop: IrLoop, unproven: UnprovenBounds, isInTry: boolean): IrFunction | undefined {
    const { bounds, computations, counters } = unproven;
    const { checked, allocations } = this;
    const moved = new Set(computations);
    if (isUsedOutside(loop, this.fn, moved)) return undefined;
    // A handler or a `finally` runs before the copy could hand a variable of its own on.
    const keepsShared = isInTry || leavesThroughFinally(loop);
    const variables = new Map(
      [...loopVariablesOf(loop, this.fn, this.ssa)].filter(([, { goesOut }]) => !(keepsShared && goesOut)),
    );
    if (![...counters.keys()].every((slot) => variables.has(slot))) return undefined;
    const values = new NewValues(checked.valueCount);
    const slots = [...checked.slots!];
    const withoutMoved = (instr: IrInstr): IrInstr =>
      mapNestedBuffers(instr, (buffer) =>
        flatMapArray(buffer, (nested) => (moved.has(nested) ? [] : withoutMoved(nested))),
      );
    const kept = withoutMoved(loop);

    const front = [...computations];
    const branch: IrInstrIfStmt = {
      kind: "if.stmt",
      cond: areWithinLimit(bounds, loop, values, front),
      then: withOwnVariables(kept, variables, slots, values),
      else: [copyOf(kept, values, labelRangeOf(checked), allocations)],
      result: null,
      resultType: null,
      site: loop.site,
    };
    const replaced = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
      flatMapArray(buffer, (instr) => (instr === loop ? [...front, branch] : mapNestedBuffers(instr, replaced)));
    const blocks = mapArray(checked.blocks, (block) => {
      const instrs = replaced(block.instrs);
      return instrs === block.instrs ? block : { ...block, instrs };
    });
    return { ...checked, blocks, slots, valueCount: values.valueCount };
  }
}

/** Whether each of `bounds` is a number that `CheckedMagnitudes` knows a limit of behind this. */
function areWithinLimit(bounds: readonly IrValueId[], loop: IrInstr, values: NewValues, out: IrInstr[]): IrValueId {
  const limit = values.constantNumber(MAX_CHECKED_BOUND, loop, out);
  return bounds
    .map((rand) => {
      const lhs = values.number({ kind: "unary", op: "f64.abs", rand }, loop, out);
      return values.word({ kind: "binary", op: "f64.le", lhs, rhs: limit }, loop, out);
    })
    .reduce((lhs, rhs) => values.word({ kind: "binary", op: "i32.and", lhs, rhs }, loop, out));
}
