// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) The code in front of a loop that answers what `independent-passes.ts` leaves open: whether the passes are
 * enough work to divide, and whether the places that they touch lie apart.
 *
 * It computes with f64, which has no overflow. A sum without negative products only ever rounds to a value on the same
 * side of a limit up to 2^53; of any other sum, the check demands that its products are exact.
 */
import { MAX_CHECKED_BOUND } from "../analysis/counter-bounds.js";
import type { IndependentPasses, PassCounter } from "../analysis/independent-passes.js";
import type { ProductSum } from "../analysis/product-sums.js";
import type { ArrayPlace, Region } from "../analysis/touched-regions.js";
import type { IrInstr, IrInstrForLoop, IrValueId } from "../core/nodes.js";
import { asVal, type IrType, irTypeEquals } from "../core/types.js";
import { NewValues } from "./new-values.js";

/** Two f64 values that a number of the loop always lies between, or is. */
interface Interval {
  readonly least: IrValueId;
  readonly greatest: IrValueId;
}

type Arithmetic = "f64.copysign" | "f64.add" | "f64.sub" | "f64.mul" | "f64.div";
type Comparison = "f64.le" | "f64.ge" | "f64.eq";

const INT32_END = 2 ** 31;
const MEMORY_END = 2 ** 32;
const GREATEST_EXACT = 2 ** 52;

export interface EntryAnswer {
  /** In front of the loop. */
  readonly code: readonly IrInstr[];
  /** An i32 that is 1 where the passes may run in any order, and are worth dividing. */
  readonly holds: IrValueId;
  /** How many passes there are, as an f64. */
  readonly passes: IrValueId;
}

export function entryCheck(
  loop: IrInstrForLoop,
  question: IndependentPasses,
  leastWork: number,
  added: NewValues,
  types: ReadonlyMap<IrValueId, IrType>,
): EntryAnswer {
  const work = new EntryCode(loop, added, types);
  const { passes, last } = work.enterOuter(question.counter);
  question.inner.forEach((counter) => work.enterInner(counter));
  work.demand("f64.ge", work.instructionsOf(question, passes), work.constant(leastWork));
  work.demandArrays(question);
  const apart = work.fork();
  question.magnitudes.forEach((magnitude) => apart.demandWord(magnitude));
  apart.demandApart(question, last);
  const holds = added.word(
    {
      kind: "if",
      cond: work.holds(),
      then: apart.code,
      thenValue: apart.holds(),
      ...work.never(),
    },
    loop,
    work.code,
  );
  return { code: work.code, holds, passes };
}

class EntryCode {
  readonly code: IrInstr[] = [];
  private readonly demands = new Set<IrValueId>();

  constructor(
    private readonly loop: IrInstrForLoop,
    private readonly added: NewValues,
    private readonly types: ReadonlyMap<IrValueId, IrType>,
    /** The counters that have been entered, and the values from in front of the loop that have been read. */
    private readonly intervals = new Map<IrValueId, Interval>(),
  ) {}

  /** Code that runs behind this one, where this one lets it. */
  fork(): EntryCode {
    return new EntryCode(this.loop, this.added, this.types, new Map(this.intervals));
  }

  constant(value: number): IrValueId {
    return this.added.constantNumber(value, this.loop, this.code);
  }

  demand(op: Comparison, lhs: IrValueId, rhs: IrValueId): void {
    this.demands.add(this.added.word({ kind: "binary", op, lhs, rhs }, this.loop, this.code));
  }

  demandWord(sum: ProductSum): void {
    this.demand("f64.le", this.intervalOf(sum).greatest, this.constant(INT32_END - 1));
  }

  /** Whether all demands are met. */
  holds(): IrValueId {
    const both = (lhs: IrValueId, rhs: IrValueId): IrValueId =>
      this.added.word({ kind: "binary", op: "i32.and", lhs, rhs }, this.loop, this.code);
    return [...this.demands].reduce(both);
  }

  never(): { else: readonly IrInstr[]; elseValue: IrValueId } {
    const code: IrInstr[] = [];
    return {
      else: code,
      elseValue: this.added.constantWord(0, this.loop, code),
    };
  }

  /** The outer counter ends on the value of its last pass, which `end` may be far behind. */
  enterOuter(counter: PassCounter): { passes: IrValueId; last: IrValueId } {
    const { first, end } = this.headOf(counter);
    const step = this.constant(counter.step);
    const distance = this.calculate("f64.sub", end.greatest, first.least);
    const steps = counter.step === 1 ? distance : this.calculate("f64.div", distance, step);
    const passes = this.added.number({ kind: "unary", op: "f64.ceil", rand: steps }, this.loop, this.code);
    const before = this.calculate("f64.sub", passes, this.constant(1));
    const last = this.calculate("f64.add", first.least, this.calculate("f64.mul", before, step));
    this.intervals.set(counter.value, { least: first.least, greatest: last });
    return { passes, last };
  }

  enterInner(counter: PassCounter): void {
    const { first, end } = this.headOf(counter);
    const last = this.calculate("f64.sub", end.greatest, this.constant(1));
    // A loop without passes touches nothing. Its interval must not end in front of its start.
    this.intervals.set(counter.value, {
      least: first.least,
      greatest: this.greater(first.least, last),
    });
  }

  /** The counter and its end stay among the integers from 0 on that an i32 holds. */
  private headOf(counter: PassCounter): { first: Interval; end: Interval } {
    const first = this.intervalOf(counter.first);
    const end = this.intervalOf(counter.end);
    this.demand("f64.ge", first.least, this.constant(0));
    this.demand("f64.le", first.greatest, this.constant(INT32_END - 1));
    this.demand("f64.ge", end.least, this.constant(0));
    this.demand("f64.le", end.greatest, this.constant(Math.min(MAX_CHECKED_BOUND, INT32_END - counter.step)));
    return { first, end };
  }

  /** At most: a loop inside may have fewer passes than the greatest value of its end lets it. */
  instructionsOf({ counter, work }: IndependentPasses, passes: IrValueId): IrValueId {
    const countOf = (within: PassCounter): IrValueId => {
      if (within === counter) return passes;
      const { least, greatest } = this.intervals.get(within.value)!;
      const count = this.calculate("f64.add", this.calculate("f64.sub", greatest, least), this.constant(1));
      return within.step === 1 ? count : this.calculate("f64.div", count, this.constant(within.step));
    };
    const counts = new Map<PassCounter, IrValueId>();
    const total = work.map(({ instructions, within }) =>
      within.reduce((product, each) => {
        if (!counts.has(each)) counts.set(each, countOf(each));
        return this.calculate("f64.mul", product, counts.get(each)!);
      }, this.constant(instructions)),
    );
    return total.reduce((sum, part) => this.calculate("f64.add", sum, part));
  }

  /** What one pass writes no other one touches, and all of it is memory. */
  demandApart({ counter, regions }: IndependentPasses, last: IrValueId): void {
    const first = this.intervals.get(counter.value)!.least;
    const spans = regions.map((region) => {
      const { slope, inPass } = this.extentOf(region);
      if (region.isWritten) {
        const size = this.calculate("f64.sub", inPass.greatest, inPass.least);
        this.demand("f64.le", size, this.calculate("f64.mul", slope, this.constant(counter.step)));
      }
      const least = this.calculate("f64.add", this.calculate("f64.mul", slope, first), inPass.least);
      const greatest = this.calculate("f64.add", this.calculate("f64.mul", slope, last), inPass.greatest);
      this.demand("f64.ge", least, this.constant(0));
      this.demand("f64.le", greatest, this.endOf(region.array));
      return { ...region, least, greatest };
    });
    spans.forEach((one, index) => {
      for (const other of spans.slice(index + 1)) {
        if ((one.isWritten || other.isWritten) && mayShare(one.array, other.array)) this.demandDisjoint(one, other);
      }
    });
  }

  /** The arrays exist, so that the code behind can ask for their lengths. */
  demandArrays({ regions }: IndependentPasses): void {
    const { added, loop, code } = this;
    for (const { array } of regions) {
      const type = array.kind === "vec" ? this.types.get(array.value) : undefined;
      if (array.kind !== "vec" || type?.kind !== "vec" || !type.nullable) continue;
      const isMissing = added.word({ kind: "unary", op: "ref.is_null", rand: array.value }, loop, code);
      this.demands.add(added.word({ kind: "unary", op: "i32.eqz", rand: isMissing }, loop, code));
    }
  }

  /** How many places the array has. */
  private endOf(array: ArrayPlace): IrValueId {
    if (array.kind !== "vec") return this.constant(array.kind === "memory" ? MEMORY_END : array.length);
    const { added, loop, code } = this;
    const length = added.word({ kind: "vec.len", vec: array.value, integer: true }, loop, code);
    return added.number({ kind: "unary", op: "f64.convert_i32_s", rand: length }, loop, code);
  }

  private demandDisjoint(one: Interval & Region, other: Interval & Region): void {
    const { added, loop, code } = this;
    const before = added.word({ kind: "binary", op: "f64.le", lhs: one.greatest, rhs: other.least }, loop, code);
    const behind = added.word({ kind: "binary", op: "f64.le", lhs: other.greatest, rhs: one.least }, loop, code);
    const apart = added.word({ kind: "binary", op: "i32.or", lhs: before, rhs: behind }, loop, code);
    this.demands.add(this.orDifferent(one.array, other.array, apart));
  }

  /** Whether `apart` holds, or the arrays are two. */
  private orDifferent(one: ArrayPlace, other: ArrayPlace, apart: IrValueId): IrValueId {
    if (one.kind !== "vec" || other.kind !== "vec" || one.value === other.value) return apart;
    const { added, loop, code } = this;
    const same = added.word({ kind: "binary", op: "ref.eq", lhs: one.value, rhs: other.value }, loop, code);
    const differ = added.word({ kind: "unary", op: "i32.eqz", rand: same }, loop, code);
    return added.word({ kind: "binary", op: "i32.or", lhs: differ, rhs: apart }, loop, code);
  }

  /** The places that a pass would touch if the outer counter were 0, and how far they move when it grows by 1. */
  private extentOf({ slope, touched }: Region): {
    slope: IrValueId;
    inPass: Interval;
  } {
    const each = touched.map(({ start, size }): Interval => {
      const { least, greatest } = this.intervalOf(start);
      return {
        least,
        greatest: this.calculate("f64.add", greatest, this.constant(size)),
      };
    });
    const inPass = each.reduce((all, { least, greatest }) => ({
      least: this.lesser(all.least, least),
      greatest: this.greater(all.greatest, greatest),
    }));
    return { slope: this.intervalOf(slope).least, inPass };
  }

  private intervalOf(sum: ProductSum): Interval {
    const added: Interval[] = [];
    const removed: Interval[] = [];
    for (const { factor, values } of sum.values()) {
      const product = values
        .map((value) => this.valueOf(value))
        .reduce((lhs, rhs) => this.product(lhs, rhs), exactly(this.constant(Math.abs(factor))));
      (factor > 0 ? added : removed).push(product);
    }
    const total = (parts: readonly Interval[]): Interval =>
      parts.length ? parts.reduce((lhs, rhs) => this.each("f64.add", lhs, rhs)) : exactly(this.constant(0));
    const plus = total(added);
    if (!removed.length) return plus;
    this.demand("f64.le", plus.greatest, this.constant(GREATEST_EXACT));
    const minus = total(removed);
    return this.each("f64.sub", plus, {
      least: minus.greatest,
      greatest: minus.least,
    });
  }

  /** A value from in front of the loop is demanded to be positive, so that a product grows with each of its values. */
  private valueOf(value: IrValueId): Interval {
    const known = this.intervals.get(value);
    if (known) return known;
    const number = this.numberIn(value);
    this.intervals.set(value, exactly(number));
    return exactly(number);
  }

  /** Demands an integer without a sign: a counter that starts at -0 divides 1 by it. */
  private numberIn(value: IrValueId): IrValueId {
    const { added, loop, code } = this;
    if (asVal(this.types.get(value)!)?.kind !== "f64") {
      const number = added.number({ kind: "unary", op: "f64.convert_i32_s", rand: value }, loop, code);
      this.demand("f64.ge", number, this.constant(0));
      return number;
    }
    const one = this.constant(1);
    this.demand("f64.eq", this.calculate("f64.copysign", one, value), one);
    this.demand("f64.eq", value, added.number({ kind: "unary", op: "f64.trunc", rand: value }, loop, code));
    return value;
  }

  private product(lhs: Interval, rhs: Interval): Interval {
    return this.each("f64.mul", lhs, rhs);
  }

  private each(op: Arithmetic, lhs: Interval, rhs: Interval): Interval {
    const least = this.calculate(op, lhs.least, rhs.least);
    const isExact = lhs.least === lhs.greatest && rhs.least === rhs.greatest;
    return {
      least,
      greatest: isExact ? least : this.calculate(op, lhs.greatest, rhs.greatest),
    };
  }

  private calculate(op: Arithmetic, lhs: IrValueId, rhs: IrValueId): IrValueId {
    return this.added.number({ kind: "binary", op, lhs, rhs }, this.loop, this.code);
  }

  private lesser(lhs: IrValueId, rhs: IrValueId): IrValueId {
    return this.choose("f64.le", lhs, rhs);
  }

  private greater(lhs: IrValueId, rhs: IrValueId): IrValueId {
    return this.choose("f64.ge", lhs, rhs);
  }

  private choose(op: Comparison, lhs: IrValueId, rhs: IrValueId): IrValueId {
    if (lhs === rhs) return lhs;
    const condition = this.added.word({ kind: "binary", op, lhs, rhs }, this.loop, this.code);
    return this.added.number({ kind: "select", condition, whenTrue: lhs, whenFalse: rhs }, this.loop, this.code);
  }
}

const exactly = (value: IrValueId): Interval => ({
  least: value,
  greatest: value,
});

/** Whether two arrays may be one. */
function mayShare(one: ArrayPlace, other: ArrayPlace): boolean {
  if (one.kind === "vec" && other.kind === "vec") return irTypeEquals(one.elementType, other.elementType);
  return one.kind === "buffer" && other.kind === "buffer" ? one.id === other.id : one.kind === other.kind;
}
