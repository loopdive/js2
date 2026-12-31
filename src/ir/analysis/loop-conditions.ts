// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566, #10685) What has to hold in front of a nest of loops so that something is true in all of its passes. What the
 * compiler cannot tell is left to the running program: whether `w` is a whole number, or two arrays are different ones.
 */
import type { IrType, IrValueId } from "../core/nodes.js";
import { type IrNumberBuffer, typedArrayType } from "../core/number-buffers.js";
import { irTypeEquals } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import { allocatesArray } from "./element-dependence.js";
import { addPolynomials, constantOf, constantPolynomial, type Polynomial } from "./integer-polynomial.js";
import { keyOf, type LoopConstant, type LoopConstants } from "./loop-constants.js";
import { type Counted, type Counters, type Form, LoopForms } from "./loop-forms.js";
import { type LoopRange, loopRangeOf } from "./loop-range.js";
import type { IrLoop } from "./slot-ssa.js";

/** An array that is the same in all passes. */
export type LoopArray = IrNumberBuffer | LoopConstant;

export const isBuffer = (array: LoopArray): array is IrNumberBuffer => "element" in array;
const nameOf = (array: LoopArray): string => (isBuffer(array) ? `buffer ${array.id}` : keyOf(array));

/** What an array holds. Whether a value can also be null says nothing about which array it is. */
function elementTypeOf(array: LoopArray): IrType {
  const type = isBuffer(array) ? typedArrayType(array) : array.type;
  return type.kind === "vec" ? type.elementType : type;
}

export interface EntryConditions {
  /** The numbers that the atoms of the polynomials stand for. All have to be whole and not negative. */
  readonly numbers: ReadonlyMap<number, LoopConstant>;
  /** Each of these has to be greater than zero. */
  readonly positive: readonly Polynomial[];
  /** The arrays of each pair have to be two. */
  readonly distinct: readonly (readonly [LoopArray, LoopArray])[];
}

/** A counter that takes greater steps has few passes. */
export const GREATEST_STEP = 2 ** 16;

/** Greater numbers could wrap around as an `i32` when the counter stands one step behind the end. */
const LIMIT = 2 ** 31 - GREATEST_STEP;

export class LoopConditions {
  readonly forms: LoopForms;
  readonly #constants: LoopConstants;
  readonly #facts: SlotFacts;
  readonly #positive = new Map<string, Polynomial>();
  readonly #distinct = new Map<string, readonly [LoopArray, LoopArray]>();
  #canHold = true;

  constructor(constants: LoopConstants, facts: SlotFacts, types: ReadonlyMap<IrValueId, IrType>) {
    this.#constants = constants;
    this.#facts = facts;
    this.forms = new LoopForms(facts, types, constants);
  }

  /** Whether the compiler knows of none that it does not. */
  get canHold(): boolean {
    return this.#canHold;
  }

  answer(): EntryConditions {
    const [positive, distinct] = [[...this.#positive.values()], [...this.#distinct.values()]];
    return { numbers: this.forms.numbers(), positive, distinct };
  }

  neverHold(): void {
    this.#canHold = false;
  }

  /** The loop with `range` that all others are in. */
  enterOuter(range: LoopRange): Counted | undefined {
    const outer = this.forms.countOuter(range);
    if (outer) this.mustFit(outer.first, outer.end);
    return outer;
  }

  /** `loop`, if its bounds are known, and the counters in its body. */
  enterInner(loop: IrLoop, around: Counters): { readonly counted?: Counted; readonly counters: Counters } {
    const range = loopRangeOf(loop, this.#facts);
    const counted = range && this.forms.countInner(range, around);
    if (!counted) return { counters: around };
    this.mustFit(counted.first, counted.end);
    return { counted, counters: new Map([...around, [range.header, counted.counter]]) };
  }

  /** Nothing that is computed on the way to `forms` wraps around. */
  mustFit(...forms: readonly Form[]): void {
    for (const { size } of forms) this.mustBeBelow(size, constantPolynomial(LIMIT));
  }

  /** `sum` is below `end` in all passes. */
  mustBeBelow(sum: Polynomial, end: Polynomial): void {
    this.mustBePositive(addPolynomials(end, this.forms.extreme(sum, "greatest"), -1));
  }

  /** Leaves to the running program what the compiler cannot tell. */
  mustBePositive(number: Polynomial): void {
    const known = constantOf(number);
    if (known === undefined) this.#positive.set(JSON.stringify([...number]), number);
    else if (!(known > 0)) this.neverHold();
  }

  /**
   * Whether `store` and `other` are one array. If not, what is stored into the one must not be read from or stored into the
   * other: they have to be two.
   */
  areOne(store: LoopArray | undefined, other: LoopArray | undefined): boolean {
    if (store === undefined || other === undefined) this.neverHold();
    else if (nameOf(store) === nameOf(other)) return true;
    else this.#mustDiffer(store, other);
    return false;
  }

  #mustDiffer(store: LoopArray, other: LoopArray): void {
    const arrays = [store, other] as const;
    if (!irTypeEquals(elementTypeOf(store), elementTypeOf(other)) || arrays.every((array) => this.#isKnown(array)))
      return;
    // The program stores to no value that is this buffer, so the other array is none that matters.
    if (arrays.some((array) => isBuffer(array) && !array.isValue)) return;
    this.#distinct.set(arrays.map(nameOf).sort().join(), arrays);
  }

  /** Whether `array` is one that the compiler tells from all others. */
  #isKnown(array: LoopArray): boolean {
    if (isBuffer(array)) return true;
    const def = array.value === undefined ? undefined : this.#facts.defs.get(array.value);
    return def !== undefined && allocatesArray(def);
  }

  /** The array that an access reads or stores an element of, if it is the same one in all passes. */
  arrayAt(access: { readonly vec: IrValueId } | { readonly buffer: IrNumberBuffer }): LoopArray | undefined {
    return "vec" in access ? this.arrayOf(access.vec) : access.buffer;
  }

  /** The array that `vec` is in all passes. */
  arrayOf(vec: IrValueId): LoopArray | undefined {
    const def = this.#facts.defs.get(vec);
    return def?.kind === "buffer.value" ? def.buffer : this.#constants.of(vec);
  }
}
