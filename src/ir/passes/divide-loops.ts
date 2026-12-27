// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) Offers the passes of a long loop to several threads, where they are independent:
 *
 *     const work = h * w * 40;
 *     const isDone = work >= 40000 && isWhole(w) && … && draw$passes0(0, h, 1, work, out, w);  // the backend divides 0 … h
 *     if (!isDone) for (let y = 0; y < h; y++) …                                               // the old loop
 *
 *     function draw$passes0(from, to, step, work, out, w) { for (let y = from; y < to; y++) … return true; }
 *
 * `divisible-loop.ts` proves that the passes are independent, or says what has to hold for it. Without helpers the old loop
 * runs, which has all that the passes behind this one know of the function around it.
 */
import type { SlotFacts } from "../analysis/affine-index.js";
import { type DivisibleLoop, divisibleLoop, isBuffer, LEAST_WORK, type LoopArray } from "../analysis/divisible-loop.js";
import { atomsOf, type Polynomial } from "../analysis/integer-polynomial.js";
import type { LoopConstant } from "../analysis/loop-constants.js";
import type { Expected } from "../analysis/loop-reads.js";
import { type NumberFunctions, numberFunctionsOf } from "../analysis/number-functions.js";
import { type IrLoop, isIrLoop, slotSsaOf } from "../analysis/slot-ssa.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { forEachInstr, irValueTypes } from "../analysis/value-types.js";
import type { IrSyntheticUnitProvenance } from "../identity.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import { typedArrayType } from "../core/number-buffers.js";
import { irTypeEquals } from "../core/types.js";
import {
  collectUses,
  flatMapArray,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrValueId,
  mapArray,
  mapNestedBuffers,
} from "../core/nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { renameDirectOperands } from "./inline-small.js";
import { type LoopPasses, loopPassesFunction } from "./loop-passes-function.js";
import { type Computation, F64, NewValues } from "./new-values.js";

/** `functions` with calls beside their divisible loops, and the functions that those call. `added` gets to know the latter. */
export function divideLoops(
  functions: readonly IrFunction[],
  added: (unit: IrSyntheticUnitProvenance) => void,
): readonly IrFunction[] {
  const costOfCall = numberFunctionsOf(functions);
  return functions.flatMap((fn) => {
    const { front, passes } = divided(fn, costOfCall);
    for (const { provenance } of passes) added(provenance);
    return [front, ...passes.map((one) => one.fn)];
  });
}

function divided(
  fn: IrFunction,
  costOfCall: NumberFunctions,
): { readonly front: IrFunction; readonly passes: readonly LoopPasses[] } {
  let hasLoop = false;
  forEachInstr(fn, (instr) => {
    hasLoop ||= isIrLoop(instr);
  });
  const ssa = hasLoop ? slotSsaOf(fn) : undefined;
  if (!ssa) return { front: fn, passes: [] };
  const facts: SlotFacts = { defs: definitionsOf(fn), ssa };
  const types = irValueTypes(fn);
  const values = new NewValues(fn.valueCount);
  const added: LoopPasses[] = [];

  /** Outer loops first: dividing one is enough. */
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const found = isIrLoop(instr) && divisibleLoop(instr, facts, types, costOfCall);
      if (!found) return mapNestedBuffers(instr, rewrite);
      const passes = loopPassesFunction(fn, found, facts, added.length);
      added.push(passes);
      return new LoopFront(instr, found, values, facts.defs).offer(passes);
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return { front: added.length === 0 ? fn : { ...fn, valueCount: values.valueCount, blocks }, passes: added };
}

/** What a divisible loop asks and computes before it begins. */
class LoopFront {
  readonly #loop: IrLoop;
  readonly #found: DivisibleLoop;
  readonly #values: NewValues;
  readonly #definitions: SlotFacts["defs"];

  constructor(loop: IrLoop, found: DivisibleLoop, values: NewValues, definitions: SlotFacts["defs"]) {
    this.#loop = loop;
    this.#found = found;
    this.#values = values;
    this.#definitions = definitions;
  }

  /** What stands in the place of the loop. */
  offer(passes: LoopPasses): readonly IrInstr[] {
    const loop = this.#loop;
    const out: IrInstr[] = [];
    const isDone = this.#ifExpected(this.#found.reads.expected, (then) => this.#shared(passes, then), out);
    const cond = this.#values.word({ kind: "unary", op: "i32.eqz", rand: isDone }, loop, out);
    out.push({ kind: "if.stmt", cond, then: [loop], else: [], result: null, resultType: null, site: loop.site });
    return out;
  }

  /** `next()`, if all is as expected. */
  #ifExpected([first, ...rest]: readonly Expected[], next: (out: IrInstr[]) => IrValueId, out: IrInstr[]): IrValueId {
    return first ? this.#and(this.#holds(first, out), (then) => this.#ifExpected(rest, next, then), out) : next(out);
  }

  #holds(expected: Expected, out: IrInstr[]): IrValueId {
    const word = (computation: Computation): IrValueId => this.#values.word(computation, this.#loop, out);
    if ("error" in expected) return word({ kind: "unary", op: "i32.eqz", rand: this.#valueOf(expected.error, out) });
    const value = this.#valueOf(expected.object, out);
    return expected.shapes
      .map((targetShape) =>
        this.#values.define({ kind: "class.instanceof", value, targetShape }, irBool(), this.#loop, out),
      )
      .reduce((lhs, rhs) => word({ kind: "binary", op: "i32.or", lhs, rhs }));
  }

  /** Whether the passes are independent, worth it and done. */
  #shared(passes: LoopPasses, out: IrInstr[]): IrValueId {
    const { numbers: constants, work: products } = this.#found;
    const numbers = new Map([...constants].map(([atom, constant]) => [atom, this.#numberOf(constant, out)]));
    const work = this.#sum(products, numbers, out);
    const least = this.#values.constantNumber(LEAST_WORK, this.#loop, out);
    const isLong = this.#values.word({ kind: "binary", op: "f64.ge", lhs: work, rhs: least }, this.#loop, out);
    const areIndependent = this.#and(isLong, (then) => this.#allHold(numbers, then), out);
    return this.#and(areIndependent, (then) => this.#call(passes, numbers, work, then), out);
  }

  /** `cond && next()` */
  #and(cond: IrValueId, next: (then: IrInstr[]) => IrValueId, out: IrInstr[]): IrValueId {
    const then: IrInstr[] = [];
    const thenValue = next(then);
    const no: IrInstr[] = [];
    const elseValue = this.#values.constantWord(0, this.#loop, no);
    return this.#values.word({ kind: "if", cond, then, thenValue, else: no, elseValue }, this.#loop, out);
  }

  /** Whether the function has run the passes. */
  #call(
    { fn, captures }: LoopPasses,
    numbers: ReadonlyMap<number, IrValueId>,
    work: IrValueId,
    out: IrInstr[],
  ): IrValueId {
    const { first, end, range } = this.#found;
    const wordOf = (sum: Polynomial): IrValueId => {
      const rand = this.#sum(sum, numbers, out);
      return this.#values.word({ kind: "unary", op: "i32.trunc_sat_f64_s", rand }, this.#loop, out);
    };
    const args = [
      wordOf(first),
      wordOf(end),
      this.#values.constantWord(range.step, this.#loop, out),
      work,
      ...captures.map((constant) => this.#valueOf(constant, out)),
    ];
    return this.#values.word({ kind: "call", target: irUnitFuncRef(fn), args }, this.#loop, out);
  }

  /** Whether the numbers are whole and not negative, the sums greater than zero, and the arrays different ones. */
  #allHold(numbers: ReadonlyMap<number, IrValueId>, out: IrInstr[]): IrValueId {
    const { positive, distinct } = this.#found;
    const word = (computation: Computation): IrValueId => this.#values.word(computation, this.#loop, out);
    const zero = this.#values.constantNumber(0, this.#loop, out);
    const tests: IrValueId[] = [];
    for (const number of numbers.values()) {
      const whole = this.#values.number({ kind: "unary", op: "f64.trunc", rand: number }, this.#loop, out);
      tests.push(word({ kind: "binary", op: "f64.eq", lhs: whole, rhs: number }));
      tests.push(word({ kind: "binary", op: "f64.ge", lhs: number, rhs: zero }));
    }
    for (const sum of positive)
      tests.push(word({ kind: "binary", op: "f64.gt", lhs: this.#sum(sum, numbers, out), rhs: zero }));
    for (const [array, other] of distinct) {
      const [lhs, rhs] = [this.#arrayOf(array, out), this.#arrayOf(other, out)];
      tests.push(word({ kind: "unary", op: "i32.eqz", rand: word({ kind: "binary", op: "ref.eq", lhs, rhs }) }));
    }
    return tests.reduce(
      (lhs, rhs) => word({ kind: "binary", op: "i32.and", lhs, rhs }),
      this.#values.constantWord(1, this.#loop, out),
    );
  }

  /** `polynomial` as an `f64`. */
  #sum(polynomial: Polynomial, numbers: ReadonlyMap<number, IrValueId>, out: IrInstr[]): IrValueId {
    const calculate = (op: "f64.add" | "f64.mul", lhs: IrValueId, rhs: IrValueId): IrValueId =>
      this.#values.number({ kind: "binary", op, lhs, rhs }, this.#loop, out);
    let sum: IrValueId | undefined;
    for (const [product, factor] of polynomial) {
      const factors = atomsOf(product).map((atom) => numbers.get(atom)!);
      if (factor !== 1 || factors.length === 0) factors.push(this.#values.constantNumber(factor, this.#loop, out));
      const term = factors.reduce((lhs, rhs) => calculate("f64.mul", lhs, rhs));
      sum = sum === undefined ? term : calculate("f64.add", sum, term);
    }
    return sum ?? this.#values.constantNumber(0, this.#loop, out);
  }

  #numberOf(constant: LoopConstant, out: IrInstr[]): IrValueId {
    const value = this.#valueOf(constant, out);
    if (irTypeEquals(constant.type, F64)) return value;
    return this.#values.number({ kind: "unary", op: "f64.convert_i32_s", rand: value }, this.#loop, out);
  }

  #arrayOf(array: LoopArray, out: IrInstr[]): IrValueId {
    if (!isBuffer(array)) return this.#valueOf(array, out);
    return this.#values.define({ kind: "buffer.value", buffer: array }, typedArrayType(array), this.#loop, out);
  }

  /** What stays the same in the loop, computed once more if only the loop computes it. */
  #valueOf(constant: LoopConstant, out: IrInstr[]): IrValueId {
    if (constant.slot !== undefined)
      return this.#values.define({ kind: "slot.read", slotIndex: constant.slot }, constant.type, this.#loop, out);
    return this.#computed(constant.value, new Map(), out);
  }

  /** `value` as it is in all passes, where `known` has what `out` computed before. */
  #computed(value: IrValueId, known: Map<IrValueId, IrValueId>, out: IrInstr[]): IrValueId {
    const { constants } = this.#found;
    const def = this.#definitions.get(value);
    if (!def || !constants.inside.has(def)) return value;
    const before = known.get(value);
    if (before !== undefined) return before;
    // The object is known to be of the class that a guard asks for.
    const result =
      def.kind !== "if"
        ? this.#repeated(def, known, out)
        : constants.isGuard(def)
          ? this.#computed(def.thenValue, known, out)
          : this.#chosen(def, known, out);
    known.set(value, result);
    return result;
  }

  #repeated(instr: IrInstr, known: Map<IrValueId, IrValueId>, out: IrInstr[]): IrValueId {
    const operands = new Map(collectUses(instr).map((operand) => [operand, this.#computed(operand, known, out)]));
    return this.#values.define(renameDirectOperands(instr, operands), instr.resultType!, this.#loop, out);
  }

  #chosen(choice: IrInstrIf, known: Map<IrValueId, IrValueId>, out: IrInstr[]): IrValueId {
    const cond = this.#computed(choice.cond, known, out);
    const [then, otherwise]: [IrInstr[], IrInstr[]] = [[], []];
    const thenValue = this.#computed(choice.thenValue, new Map(known), then);
    const elseValue = this.#computed(choice.elseValue, new Map(known), otherwise);
    const arms = { then, thenValue, else: otherwise, elseValue };
    return this.#values.define({ kind: "if", cond, ...arms }, choice.resultType!, this.#loop, out);
  }
}
