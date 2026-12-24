// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Lets a loop that searches a number buffer step over many elements at once (#9110). Behind each step of its counter,
 * and where enough elements follow in their buffer, it goes on to the next one that fails the comparison, or to where
 * the loop ends. The condition of the loop then finds that out as before, so it needs no other way out.
 *
 * Only for a backend with `buffer.matches`. It follows the passes that choose the type of a number and precedes
 * `branchOnOperands`, behind which a loop has no condition any more.
 */
import { MATCHED_ELEMENTS } from "../../wasm/model/neutral-instructions.js";
import { searchLoopOf, type SearchBound, type SearchLoop } from "../analysis/search-loops.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import type {
  IrBinop,
  IrFunction,
  IrInstr,
  IrInstrForLoop,
  IrInstrWhileLoop,
  IrUnop,
  IrValueId,
} from "../core/nodes.js";
import { asVal, irVal } from "../core/types.js";
import { FreshValues, rewriteBlocks, type Computation } from "./rewriting.js";

type Loop = IrInstrForLoop | IrInstrWhileLoop;
type NumberKind = "i32" | "i64" | "f64";

const KINDS = { int32: "i32", int64: "i64", f64: "f64" } as const;
const NOTHING = { result: null, resultType: null } as const;

export function searchInRuns(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const defs = definitionsOf(fn);
  const fresh = new FreshValues(fn.valueCount);
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const isLoop = instr.kind === "while.loop" || instr.kind === "for.loop";
    const search = isLoop ? searchLoopOf(instr, defs) : undefined;
    const isLong = search !== undefined && search.buffer.length >= MATCHED_ELEMENTS;
    out.push(isLong ? withSteps(instr as Loop, new RunSteps(search, instr, fresh).code()) : instr);
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: fresh.count };
}

const withSteps = (loop: Loop, steps: readonly IrInstr[]): Loop =>
  loop.kind === "for.loop"
    ? { ...loop, update: [...loop.update, ...steps] }
    : { ...loop, body: [...loop.body, ...steps] };

/** What runs behind the step of the counter. */
class RunSteps {
  /** What the condition computes, computed again for the counter as it is now. */
  private readonly copies = new Map<IrValueId, IrValueId>();

  constructor(
    private readonly search: SearchLoop,
    private readonly loop: IrInstr,
    private readonly fresh: FreshValues,
  ) {}

  code(): readonly IrInstr[] {
    const { counter, type, step, bounds, index } = this.search;
    const code: IrInstr[] = [];
    const next = this.copyOf(index, code);
    const cond = this.liesInBuffer(next, code);
    const then: IrInstr[] = [];
    const steps = bounds.reduce((least, bound) => this.stepsTo(bound, least, then), this.matches(next, then));
    const read = this.answer({ kind: "slot.read", slotIndex: counter, ...NOTHING }, type, then);
    const taken = type === "i64" ? this.unary("i64.extend_i32_s", steps, type, then) : steps;
    const value = this.binary(step === 1 ? `${type}.add` : `${type}.sub`, read, taken, type, then);
    then.push({ kind: "slot.write", slotIndex: counter, value, ...NOTHING });
    code.push({ kind: "if.stmt", cond, then, else: [], ...NOTHING, site: this.loop.site });
    return code;
  }

  /** Whether the elements from the one at `next` on all lie in the buffer. */
  private liesInBuffer(next: IrValueId, out: IrInstr[]): IrValueId {
    const { direction, buffer } = this.search;
    const kind = this.indexKind();
    const others = MATCHED_ELEMENTS - 1;
    const isLast = direction === -1;
    const first = isLast ? this.binary(`${kind}.sub`, next, this.constant(kind, others, out), kind, out) : next;
    return this.binary(`${kind}.lt_u`, first, this.constant(kind, buffer.length - others, out), "i32", out);
  }

  private matches(next: IrValueId, out: IrInstr[]): IrValueId {
    const { relation, direction, buffer, key } = this.search;
    const index = this.indexKind() === "i64" ? this.unary("i32.wrap_i64", next, "i32", out) : next;
    const value = this.copyOf(key, out);
    return this.answer({ kind: "buffer.matches", relation, direction, buffer, index, value, ...NOTHING }, "i32", out);
  }

  /** `steps`, or as many as are left to `bound` if that is less. */
  private stepsTo({ less, greater, orEqual, operands }: SearchBound, steps: IrValueId, out: IrInstr[]): IrValueId {
    const kind = KINDS[operands];
    let left = this.binary(`${kind}.sub`, this.copyOf(greater, out), this.copyOf(less, out), kind, out);
    if (orEqual) left = this.binary(`${kind}.add`, left, this.constant(kind, 1, out), kind, out);
    const isWide = kind === "i64";
    if (kind === "f64") left = this.unary("i32.trunc_sat_f64_s", left, "i32", out);
    const whenTrue = isWide ? this.unary("i64.extend_i32_s", steps, "i64", out) : steps;
    const condition = this.binary(isWide ? "i64.lt_u" : "i32.lt_u", whenTrue, left, "i32", out);
    const least = this.answer({ kind: "select", condition, whenTrue, whenFalse: left }, isWide ? "i64" : "i32", out);
    return isWide ? this.unary("i32.wrap_i64", least, "i32", out) : least;
  }

  private copyOf(value: IrValueId, out: IrInstr[]): IrValueId {
    const def = this.search.computed.get(value);
    if (!def) return value;
    let copy = this.copies.get(value);
    if (copy === undefined) {
      copy = this.fresh.answer(
        mapDirectUses(def, (operand) => this.copyOf(operand, out)),
        def.resultType!,
        def,
        out,
      );
      this.copies.set(value, copy);
    }
    return copy;
  }

  private indexKind(): "i32" | "i64" {
    const { computed, index } = this.search;
    return asVal(computed.get(index)!.resultType!)!.kind as "i32" | "i64";
  }

  private answer(computation: Computation, kind: NumberKind, out: IrInstr[]): IrValueId {
    return this.fresh.answer(computation, irVal({ kind }), this.loop, out);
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
