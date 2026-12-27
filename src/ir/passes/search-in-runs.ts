// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Lets a loop that searches a number buffer step over many elements at once (#9110). Behind each step of its counter,
 * and where enough elements follow in their buffer, it goes on to the next one that fails the comparison, or to where
 * the loop ends. The condition of the loop then finds that out as before, so it needs no other way out.
 *
 * Only for a backend with `buffer.matches`. It follows the passes that choose the type of a number and precedes
 * `slotsToValues`, behind which the counter is no slot any more. What a test alone reads from a slot has to be a value.
 */
import { MATCHED_ELEMENTS } from "../../wasm/model/neutral-instructions.js";
import { searchLoopOf, type SearchBound, type SearchLoop } from "../analysis/search-loops.js";
import { isIrLoop } from "../analysis/slot-ssa.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { forEachInstr } from "../analysis/value-types.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import type { IrBinop, IrFunction, IrInstr, IrUnop, IrValueId } from "../core/nodes.js";
import { irVal } from "../core/types.js";
import { appendTo } from "../packed/edits.js";
import { onPacked } from "../packed/reading.js";
import { type Computation, NewValues } from "./new-values.js";

type NumberKind = "i32" | "i64" | "f64";

const KINDS = { int32: "i32", int64: "i64", f64: "f64" } as const;
const NOTHING = { result: null, resultType: null } as const;

export function searchInRuns(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const defs = definitionsOf(fn);
  const added = new NewValues(fn.valueCount);
  /** What each loop does behind the step of its counter. */
  const steps = new Map<IrInstr, readonly IrInstr[]>();
  forEachInstr(fn, (loop) => {
    const search = isIrLoop(loop) ? searchLoopOf(loop, defs) : undefined;
    if (search && search.buffer.length >= MATCHED_ELEMENTS) steps.set(loop, new RunSteps(search, loop, added).code());
  });
  if (steps.size === 0) return fn;
  return onPacked(fn, (packed) => {
    for (const instr of packed.inOrder()) {
      const code = steps.get(packed.sources[instr]!);
      // The last buffer of a loop is its update, or its body if it has none.
      if (code) appendTo(packed, packed.buffers[instr]! + packed.bufferCount[instr]! - 1, code);
    }
    packed.valueCount = added.valueCount;
    return true;
  });
}

/** What runs behind the step of the counter. */
class RunSteps {
  /** What the condition computes, computed again for the counter as it is now. */
  private readonly copies = new Map<IrValueId, IrValueId>();

  constructor(
    private readonly search: SearchLoop,
    private readonly loop: IrInstr,
    private readonly added: NewValues,
  ) {}

  code(): readonly IrInstr[] {
    const code: IrInstr[] = [];
    const next = this.copyOf(this.search.index, code);
    const isInBuffer = this.liesInBuffer(next, code);
    const then: IrInstr[] = [];
    const steps = this.search.bounds.reduce(
      (least, bound) => this.stepsTo(bound, least, then),
      this.matches(next, then),
    );
    // An engine guesses that a long search goes on, and need not wait for the number of steps then.
    const isWhole = this.binary("i32.eq", steps, this.constant("i32", MATCHED_ELEMENTS, then), "i32", then);
    const [whole, part]: [IrInstr[], IrInstr[]] = [[], []];
    this.go(this.constant(this.search.type, MATCHED_ELEMENTS, whole), whole);
    this.go(this.search.type === "i64" ? this.unary("i64.extend_i32_s", steps, "i64", part) : steps, part);
    this.branch(isWhole, whole, part, then);
    this.branch(isInBuffer, then, [], code);
    return code;
  }

  private branch(cond: IrValueId, then: readonly IrInstr[], otherwise: readonly IrInstr[], out: IrInstr[]): void {
    out.push({ kind: "if.stmt", cond, then, else: otherwise, ...NOTHING, site: this.loop.site });
  }

  /** Moves the counter on by `steps`. */
  private go(steps: IrValueId, out: IrInstr[]): void {
    const { counter, type, step } = this.search;
    const read = this.answer({ kind: "slot.read", slotIndex: counter, ...NOTHING }, type, out);
    const value = this.binary(step === 1 ? `${type}.add` : `${type}.sub`, read, steps, type, out);
    out.push({ kind: "slot.write", slotIndex: counter, value, ...NOTHING });
  }

  /** Whether the elements from the one at `next` on all lie in the buffer. */
  private liesInBuffer(next: IrValueId, out: IrInstr[]): IrValueId {
    const { direction, buffer, indexType: kind } = this.search;
    const others = MATCHED_ELEMENTS - 1;
    const isLast = direction === -1;
    const first = isLast ? this.binary(`${kind}.sub`, next, this.constant(kind, others, out), kind, out) : next;
    return this.binary(`${kind}.lt_u`, first, this.constant(kind, buffer.length - others, out), "i32", out);
  }

  private matches(next: IrValueId, out: IrInstr[]): IrValueId {
    const { relation, direction, buffer, key, indexType } = this.search;
    const index = indexType === "i64" ? this.unary("i32.wrap_i64", next, "i32", out) : next;
    const value = this.copyOf(key, out);
    return this.answer({ kind: "buffer.matches", relation, direction, buffer, index, value, ...NOTHING }, "i32", out);
  }

  /** `steps`, or as many as are left to `bound` if that is less. */
  private stepsTo(bound: SearchBound, steps: IrValueId, out: IrInstr[]): IrValueId {
    const kind = KINDS[bound.operands];
    let left = this.binary(`${kind}.sub`, ...this.endsOf(bound, out), kind, out);
    if (bound.orEqual) left = this.binary(`${kind}.add`, left, this.constant(kind, 1, out), kind, out);
    const isWide = kind === "i64";
    if (kind === "f64") left = this.unary("i32.trunc_sat_f64_s", left, "i32", out);
    const whenTrue = isWide ? this.unary("i64.extend_i32_s", steps, "i64", out) : steps;
    const condition = this.binary(isWide ? "i64.lt_u" : "i32.lt_u", whenTrue, left, "i32", out);
    const least = this.answer({ kind: "select", condition, whenTrue, whenFalse: left }, isWide ? "i64" : "i32", out);
    return isWide ? this.unary("i32.wrap_i64", least, "i32", out) : least;
  }

  /**
   * The greater and the less operand of `bound`. The one that stays is rounded to the integer that ends the loop at the
   * same place, or the difference to it would be rounded.
   */
  private endsOf({ less, greater, orEqual, operands }: SearchBound, out: IrInstr[]): [IrValueId, IrValueId] {
    const goesUp = this.search.step === 1;
    const round = (value: IrValueId, isBound: boolean): IrValueId => {
      const copy = this.copyOf(value, out);
      if (operands !== "f64" || !isBound) return copy;
      return this.unary(goesUp === orEqual ? "f64.floor" : "f64.ceil", copy, "f64", out);
    };
    return [round(greater, goesUp), round(less, !goesUp)];
  }

  private copyOf(value: IrValueId, out: IrInstr[]): IrValueId {
    const def = this.search.computed.get(value);
    if (!def) return value;
    let copy = this.copies.get(value);
    if (copy === undefined) {
      copy = this.added.define(
        mapDirectUses(def, (operand) => this.copyOf(operand, out)),
        def.resultType!,
        def,
        out,
      );
      this.copies.set(value, copy);
    }
    return copy;
  }

  private answer(computation: Computation, kind: NumberKind, out: IrInstr[]): IrValueId {
    return this.added.define(computation, irVal({ kind }), this.loop, out);
  }

  private binary(op: IrBinop, lhs: IrValueId, rhs: IrValueId, kind: NumberKind, out: IrInstr[]): IrValueId {
    return this.answer({ kind: "binary", op, lhs, rhs }, kind, out);
  }

  private unary(op: IrUnop, rand: IrValueId, kind: NumberKind, out: IrInstr[]): IrValueId {
    return this.answer({ kind: "unary", op, rand }, kind, out);
  }

  private constant(kind: NumberKind, value: number, out: IrInstr[]): IrValueId {
    const constant = kind === "i64" ? { kind, value: BigInt(value) } : { kind, value };
    return this.answer({ kind: "const", value: constant }, kind, out);
  }
}
