// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566, #10685) Asks in front of a loop whether what `loop-conditions.ts` leaves open holds. It computes with f64: the
 * first conditions make sure that all sums and products of the others are exact.
 */
import type { SlotFacts } from "../analysis/affine-index.js";
import { atomsOf, type Polynomial } from "../analysis/integer-polynomial.js";
import type { LoopConstant, LoopConstants } from "../analysis/loop-constants.js";
import { type EntryConditions, isBuffer, type LoopArray } from "../analysis/loop-conditions.js";
import type { IrLoop } from "../analysis/slot-ssa.js";
import { typedArrayType } from "../core/number-buffers.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { irTypeEquals } from "../core/types.js";
import { ConstantsInFront } from "./constants-in-front.js";
import { type Computation, F64, type NewValues } from "./new-values.js";

/** Any other one is an i32. */
const isNumber = ({ type }: LoopConstant): boolean => irTypeEquals(type, F64);

/** The numbers that the atoms of the conditions stand for. */
export type AtomValues = ReadonlyMap<number, IrValueId>;

export class EntryCheck {
  readonly constants: ConstantsInFront;
  readonly #loop: IrLoop;
  readonly #conditions: EntryConditions;
  readonly #values: NewValues;

  constructor(
    loop: IrLoop,
    conditions: EntryConditions & { readonly constants: LoopConstants },
    definitions: SlotFacts["defs"],
    values: NewValues,
  ) {
    this.#loop = loop;
    this.#conditions = conditions;
    this.#values = values;
    this.constants = new ConstantsInFront(loop, conditions.constants, definitions, values);
  }

  numbers(out: IrInstr[]): AtomValues {
    return new Map([...this.#conditions.numbers].map(([atom, constant]) => [atom, this.#numberOf(constant, out)]));
  }

  /** Whether the numbers are whole and not negative, the sums greater than zero, and the arrays different ones. */
  allHold(numbers: AtomValues, out: IrInstr[]): IrValueId {
    const { positive, distinct } = this.#conditions;
    const word = (computation: Computation): IrValueId => this.#values.word(computation, this.#loop, out);
    const zero = this.#values.constantNumber(0, this.#loop, out);
    const tests: IrValueId[] = [];
    for (const [atom, number] of numbers) {
      if (isNumber(this.#conditions.numbers.get(atom)!)) {
        const whole = this.#values.number({ kind: "unary", op: "f64.trunc", rand: number }, this.#loop, out);
        tests.push(word({ kind: "binary", op: "f64.eq", lhs: whole, rhs: number }));
      }
      tests.push(word({ kind: "binary", op: "f64.ge", lhs: number, rhs: zero }));
    }
    for (const sum of positive)
      tests.push(word({ kind: "binary", op: "f64.gt", lhs: this.sum(sum, numbers, out), rhs: zero }));
    for (const [array, other] of distinct) {
      const [lhs, rhs] = [this.#arrayOf(array, out), this.#arrayOf(other, out)];
      tests.push(word({ kind: "unary", op: "i32.eqz", rand: word({ kind: "binary", op: "ref.eq", lhs, rhs }) }));
    }
    // There may be no test at all.
    return this.#values.all([this.#values.constantWord(1, this.#loop, out), ...tests], this.#loop, out);
  }

  /** `polynomial` as an `f64`. */
  sum(polynomial: Polynomial, numbers: AtomValues, out: IrInstr[]): IrValueId {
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
    const value = this.constants.valueOf(constant, out);
    if (isNumber(constant)) return value;
    return this.#values.number({ kind: "unary", op: "f64.convert_i32_s", rand: value }, this.#loop, out);
  }

  #arrayOf(array: LoopArray, out: IrInstr[]): IrValueId {
    if (!isBuffer(array)) return this.constants.valueOf(array, out);
    return this.#values.define({ kind: "buffer.value", buffer: array }, typedArrayType(array), this.#loop, out);
  }
}
