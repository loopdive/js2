// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Loops that look for the place of a key among elements in order (#9110), such as `while (i < n && a[i] < key) i++`:
 * nothing but the counter changes, by one in each pass, so many elements can be compared at once.
 *
 * How far such a search goes depends on the data, so an engine guesses its end wrong most of the time. A comparison
 * with a constant, or for equality, mostly scans a text, whose runs are short and alike: one element at a time is faster.
 */
import type { OrderRelation } from "../../shared/contracts/number-comparisons.js";
import {
  directUses,
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrForLoop,
  type IrInstrWhileLoop,
  type IrValueId,
} from "../core/nodes.js";
import { BUFFER_LAYOUTS, type IrNumberBuffer } from "../core/number-buffers.js";
import { asVal } from "../core/types.js";
import { mirroredRelation, orderOf, type NumberOrder } from "./counter-bounds.js";
import { effectsOf, effectsOnlyRead } from "./effects.js";
import { testedLength } from "./index-conversions.js";
import { decidedConditions } from "./slot-tests.js";
import type { IrDefinitions } from "./value-ranges.js";

/** The loop goes on while `less` is below `greater`, or no more than it, and each pass brings them one closer. */
export interface SearchBound {
  readonly less: IrValueId;
  readonly greater: IrValueId;
  readonly orEqual: boolean;
  readonly operands: NumberOrder["operands"];
}

/** The slot that counts the passes, its type, and which way it goes. */
interface Counting {
  readonly counter: number;
  readonly type: "i32" | "i64";
  readonly step: 1 | -1;
}

/** Each pass asks for `relation` of an element to the i32 `key`, which stays what it is. */
interface Comparison {
  readonly buffer: IrNumberBuffer;
  readonly index: IrValueId;
  /** An i64 has not been cut off to 32 bits yet. */
  readonly indexType: "i32" | "i64";
  /** Which way the index goes. */
  readonly direction: 1 | -1;
  readonly relation: OrderRelation;
  readonly key: IrValueId;
}

export interface SearchLoop extends Counting, Comparison {
  readonly bounds: readonly SearchBound[];
  /** The definitions of the condition, which each pass computes anew. */
  readonly computed: IrDefinitions;
}

/** `defs` are the ones of the function. */
export function searchLoopOf(loop: IrInstrForLoop | IrInstrWhileLoop, defs: IrDefinitions): SearchLoop | undefined {
  if (loop.kind === "while.loop" && loop.postCond) return undefined;
  const counting = countingOf(loop.kind === "for.loop" ? [...loop.body, ...loop.update] : loop.body, defs);
  if (!counting || !loop.cond.every((instr) => effectsOnlyRead(effectsOf(instr)))) return undefined;
  return new SearchCondition(loop.cond, counting, defs).read(loop.condValue);
}

const SUM = /^i(32|64)\.(add|sub)$/;

/** The one step of a counter that `buffer` is. */
function countingOf(buffer: readonly IrInstr[], defs: IrDefinitions): Counting | undefined {
  const write = buffer.at(-1);
  const isOperand = ({ kind }: IrInstr): boolean => kind === "slot.read" || kind === "const" || kind === "binary";
  if (write?.kind !== "slot.write" || !buffer.slice(0, -1).every(isOperand)) return undefined;
  const sum = defs.get(write.value);
  if (sum?.kind !== "binary" || !SUM.test(sum.op)) return undefined;
  const read = defs.get(sum.lhs);
  if (read?.kind !== "slot.read" || read.slotIndex !== write.slotIndex || !buffer.includes(read)) return undefined;
  if (constantOf(defs.get(sum.rhs)) !== 1) return undefined;
  const [type, operator] = sum.op.split(".") as ["i32" | "i64", string];
  return { counter: write.slotIndex, type, step: operator === "add" ? 1 : -1 };
}

function constantOf(def: IrInstr | undefined): number | undefined {
  return def?.kind === "const" && "value" in def.value ? Number(def.value.value) : undefined;
}

class SearchCondition {
  private readonly computed = new Map<IrValueId, IrInstr>();
  private readonly moves = new Map<IrValueId, number | undefined>();
  private readonly bounds: SearchBound[] = [];
  /** The tests that an index lies in a buffer of some length. */
  private readonly tests: { readonly index: IrValueId; readonly length: number }[] = [];
  private comparison: Comparison | undefined;

  constructor(
    cond: readonly IrInstr[],
    private readonly counting: Counting,
    private readonly defs: IrDefinitions,
  ) {
    for (const instr of cond)
      forEachInstrDeep(instr, (nested) => {
        if (nested.result !== null) this.computed.set(nested.result, nested);
      });
  }

  read(condition: IrValueId): SearchLoop | undefined {
    const asked = [...decidedConditions(condition, true, this.defs)];
    if (!asked.every(([value, isTrue]) => this.moveOf(value) === 0 || (isTrue && this.holdsForMany(value))))
      return undefined;
    const { comparison, tests, bounds, computed, counting } = this;
    if (!comparison) return undefined;
    const { index, indexType, buffer } = comparison;
    if (tests.some((test) => test.index !== index || test.length !== buffer.length)) return undefined;
    // A counter of int32 may go on at the other end of int32, where an index of int64 does not follow it.
    const isBounded = bounds.some(
      ({ less, greater, operands }) => operands === "int32" && [less, greater].some((value) => this.isCounter(value)),
    );
    if (counting.type !== indexType && !isBounded) return undefined;
    return { ...counting, ...comparison, bounds, computed };
  }

  /** Notes what has to be asked for `condition` to hold in passes to come, now that it held in one. */
  private holdsForMany(condition: IrValueId): boolean {
    const def = this.computed.get(condition);
    return def?.kind === "binary" && (this.isIndexTest(def) || this.isBound(def) || this.isComparison(def));
  }

  private isIndexTest(comparison: IrInstrBinary): boolean {
    const length = testedLength(comparison, this.defs);
    if (length === undefined) return false;
    this.tests.push({ index: this.wholeIndexOf(comparison.lhs), length });
    return true;
  }

  private isBound({ op, lhs, rhs }: IrInstrBinary): boolean {
    const order = orderOf(op);
    if (!order) return false;
    const { relation, operands } = order;
    const [less, greater] = relation === "lt" || relation === "le" ? [lhs, rhs] : [rhs, lhs];
    const [up, down] = [this.moveOf(less), this.moveOf(greater)];
    // Where both move, one may leave int32 before they meet.
    if (!(up === 1 && down === 0) && !(up === 0 && down === -1)) return false;
    this.bounds.push({ less, greater, orEqual: relation === "le" || relation === "ge", operands });
    return true;
  }

  private isComparison({ op, lhs, rhs }: IrInstrBinary): boolean {
    const order = orderOf(op);
    if (order?.operands !== "int32" || this.comparison) return false;
    const { relation } = order;
    this.comparison = this.compare(lhs, relation, rhs) ?? this.compare(rhs, mirroredRelation(relation), lhs);
    return this.comparison !== undefined;
  }

  private compare(element: IrValueId, relation: OrderRelation, key: IrValueId): Comparison | undefined {
    const def = this.computed.get(element);
    if (def?.kind !== "buffer.get" || BUFFER_LAYOUTS[def.buffer.element].storage !== "i32") return undefined;
    const index = this.wholeIndexOf(def.index);
    const direction = this.moveOf(index);
    if ((direction !== 1 && direction !== -1) || this.moveOf(key) !== 0) return undefined;
    if (this.defs.get(key)?.kind === "const") return undefined;
    const indexType = asVal(this.computed.get(index)!.resultType!)!.kind as Comparison["indexType"];
    return { buffer: def.buffer, index, indexType, direction, relation, key };
  }

  /** How far one pass moves a number, where that is known. */
  private moveOf(value: IrValueId): number | undefined {
    if (!this.moves.has(value)) this.moves.set(value, this.findMove(value));
    return this.moves.get(value);
  }

  private findMove(value: IrValueId): number | undefined {
    const def = this.computed.get(value);
    if (!def) return 0;
    if (this.isCounter(value)) return this.counting.step;
    if (def.kind === "binary" && SUM.test(def.op)) {
      const [lhs, rhs] = [this.moveOf(def.lhs), this.moveOf(def.rhs)];
      if (lhs === undefined || rhs === undefined) return undefined;
      return def.op.endsWith("add") ? lhs + rhs : lhs - rhs;
    }
    // A sum of int32 may go on at the other end of int32 while the wider number does not.
    const isWidened = def.kind === "unary" && (def.op === "i64.extend_i32_s" || def.op === "f64.convert_i32_s");
    if (isWidened && this.isCounter(def.rand)) return this.counting.step;
    let isFixed = directUses(def).every((operand) => this.moveOf(operand) === 0);
    forEachNestedBuffer(def, () => (isFixed = false));
    return isFixed ? 0 : undefined;
  }

  private isCounter(value: IrValueId): boolean {
    const def = this.computed.get(value);
    return def?.kind === "slot.read" && def.slotIndex === this.counting.counter;
  }

  /** `index` without what only matters where it lies in no buffer. */
  private wholeIndexOf(index: IrValueId): IrValueId {
    const def = this.computed.get(index);
    if (def?.kind === "unary" && def.op === "i32.wrap_i64") return def.rand;
    if (def?.kind !== "select") return index;
    // `x < 0 ? 2147483647 : x`: a sum that has left int32 is no index.
    const test = this.computed.get(def.condition);
    const isNegative = test?.kind === "binary" && test.op === "i32.lt_s" && constantOf(this.defs.get(test.rhs)) === 0;
    return isNegative && test.lhs === def.whenFalse ? def.whenFalse : index;
  }
}
