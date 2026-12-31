// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) The whole numbers of a nest of loops as sums of products: `y * w + x` of two counters and a width that stays the
 * same. Each counter is what it starts with and how far it has grown.
 */
import type { IrInstr, IrType, IrValueId } from "../core/nodes.js";
import { irVal } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import {
  addPolynomials,
  atomPolynomial,
  constantPolynomial,
  multiplyPolynomials,
  type Polynomial,
  substitute,
} from "./integer-polynomial.js";
import { keyOf, type LoopConstant, type LoopConstants } from "./loop-constants.js";
import type { LoopRange } from "./loop-range.js";
import { type SlotDef, unguarded } from "./slot-ssa.js";

const I32 = irVal({ kind: "i32" });

/** An index has a handful. `p = p * (a + b)` over and over would double them with every step. */
const MOST_PRODUCTS = 32;

/** A whole number, and how large anything can get that is computed on the way to it. */
export interface Form {
  readonly value: Polynomial;
  readonly size: Polynomial;
}

/** The least and the greatest number that something can be. */
interface Extremes {
  readonly least: Polynomial;
  readonly greatest: Polynomial;
}

/** A loop whose bounds are known. */
export interface Counted {
  /** By how much the counter has grown, as an atom. */
  readonly growth: number;
  readonly counter: Form;
  readonly first: Form;
  readonly end: Form;
  /** About how many, if any. */
  readonly passes: Polynomial;
}

/** The counters of the loops around a place, by the definition a read of them sees. */
export type Counters = ReadonlyMap<SlotDef, Form>;

type Slot = LoopConstant & { readonly slot: number };

const constantForm = (number: number): Form => ({
  value: constantPolynomial(number),
  size: constantPolynomial(Math.abs(number)),
});
const formOfAtom = (atom: number): Form => ({ value: atomPolynomial(atom), size: atomPolynomial(atom) });
const combined = (left: Form, right: Form, factor: number): Form => ({
  value: addPolynomials(left.value, right.value, factor),
  size: addPolynomials(left.size, right.size),
});
const product = (left: Form, right: Form): Form => ({
  value: multiplyPolynomials(left.value, right.value),
  size: multiplyPolynomials(left.size, right.size),
});

const ARITHMETIC: ReadonlyMap<string, (left: Form, right: Form) => Form | undefined> = new Map([
  ["i32.add", (left, right) => combined(left, right, 1)],
  ["f64.add", (left, right) => combined(left, right, 1)],
  ["i32.sub", (left, right) => combined(left, right, -1)],
  ["f64.sub", (left, right) => combined(left, right, -1)],
  ["i32.mul", product],
  ["f64.mul", product],
  // The sizes stay below 2^31, where `| 0` changes no whole number.
  ["js.bitor", (left, right) => (right.value.size === 0 ? left : undefined)],
]);

/** The value of a whole number stays what it is. */
const KEEPS_WHOLE: ReadonlySet<string> = new Set(["f64.convert_i32_s", "i32.trunc_sat_f64_s", "f64.trunc"]);

export class LoopForms {
  readonly #facts: SlotFacts;
  readonly #types: ReadonlyMap<IrValueId, IrType>;
  readonly #constants: LoopConstants;
  readonly #forms = new Map<IrValueId, Form>();
  readonly #numbers = new Map<string, LoopConstant & { readonly atom: number }>();
  /** By how much a counter grows, by its atom, in terms of what surrounds the loop. A loop inside has a greater atom. */
  readonly #growths = new Map<number, Extremes>();
  #atoms = 0;

  constructor(facts: SlotFacts, types: ReadonlyMap<IrValueId, IrType>, constants: LoopConstants) {
    this.#facts = facts;
    this.#types = types;
    this.#constants = constants;
  }

  /** The constants that atoms stand for. */
  numbers(): ReadonlyMap<number, LoopConstant> {
    return new Map([...this.#numbers.values()].map((constant) => [constant.atom, constant]));
  }

  /** Whether `atom` stands for how far a counter has grown. */
  isGrowth(atom: number): boolean {
    return this.#growths.has(atom);
  }

  /** The loop with `range` that all others are in, if its bounds are known. It may start with what its slot holds. */
  countOuter(range: LoopRange): Counted | undefined {
    const place = { slot: range.slot, type: I32 };
    return this.#counted(range, this.#ofSlot(range.first, place, new Map()) ?? this.#ofConstant(place), new Map());
  }

  /** A loop inside the outer one and those with the counters `around`. */
  countInner(range: LoopRange, around: Counters): Counted | undefined {
    const first = this.#ofSlot(range.first, { slot: range.slot, type: I32 }, around);
    return first && this.#counted(range, first, around);
  }

  #counted(range: LoopRange, first: Form, around: Counters): Counted | undefined {
    const bound = this.of(range.bound, around);
    if (!bound) return undefined;
    const end = range.inclusive ? combined(bound, constantForm(1), 1) : bound;
    const growth = this.#atoms++;
    const whole = addPolynomials(end.value, first.value, -1);
    this.#growths.set(growth, { least: new Map(), greatest: addPolynomials(whole, constantPolynomial(-1)) });
    return {
      growth,
      counter: combined(first, formOfAtom(growth), 1),
      first,
      end,
      passes: multiplyPolynomials(whole, constantPolynomial(1 / range.step)),
    };
  }

  /** The greatest or least value that `sum` has in any pass of the loops around it. */
  extreme(sum: Polynomial, which: keyof Extremes): Polynomial {
    const opposite = which === "greatest" ? "least" : "greatest";
    let extreme = sum;
    for (const [growth, extremes] of [...this.#growths].reverse())
      extreme = substitute(extreme, growth, (isPositive) => extremes[isPositive ? which : opposite]);
    return extreme;
  }

  /** `value` as a sum of products of counters and of what stays the same in the loop. */
  of(value: IrValueId, counters: Counters): Form | undefined {
    const form = this.#forms.get(value) ?? this.#lookInto(value, counters);
    if (!form || form.size.size > MOST_PRODUCTS) return undefined;
    this.#forms.set(value, form);
    return form;
  }

  #lookInto(value: IrValueId, counters: Counters): Form | undefined {
    const def = this.#facts.defs.get(value);
    if (def?.kind === "const" && (def.value.kind === "i32" || def.value.kind === "f64")) {
      const number = def.value.value;
      return Number.isInteger(number) ? constantForm(number) : undefined;
    }
    if (def && this.#constants.inside.has(def)) {
      if (def.kind === "slot.read") {
        const place = { slot: def.slotIndex, type: this.#types.get(value)! };
        return this.#ofSlot(this.#facts.ssa.reaching.get(value)!, place, counters);
      }
      const parts = this.#ofOperation(def, counters);
      if (parts) return parts;
    }
    const constant = this.#constants.of(value);
    return constant && this.#ofConstant(constant);
  }

  #ofOperation(def: IrInstr, counters: Counters): Form | undefined {
    if (def.kind === "unary" && KEEPS_WHOLE.has(def.op)) return this.of(def.rand, counters);
    if (def.kind !== "binary") return undefined;
    const operation = ARITHMETIC.get(def.op);
    const left = operation && this.of(def.lhs, counters);
    const right = left && this.of(def.rhs, counters);
    return right && operation!(left, right);
  }

  #ofSlot(def: SlotDef, place: Slot, counters: Counters): Form | undefined {
    const seen = unguarded(def);
    const counter = counters.get(seen);
    if (counter) return counter;
    if (seen.kind === "write") {
      const { write } = seen;
      if (this.#constants.inside.has(write) || this.#facts.defs.get(write.value)?.kind === "const")
        return this.of(write.value, counters);
    }
    return this.#constants.written.has(place.slot) ? undefined : this.#ofConstant(place);
  }

  #ofConstant(constant: LoopConstant): Form {
    const key = keyOf(constant);
    if (!this.#numbers.has(key)) this.#numbers.set(key, { ...constant, atom: this.#atoms++ });
    return formOfAtom(this.#numbers.get(key)!.atom);
  }
}
