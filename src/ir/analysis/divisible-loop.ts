// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) Whether several threads may share the passes of a loop, each of them taking some:
 *
 *     for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = f(x, y);
 *
 * They may when no pass sees what another one stores and nothing but elements of arrays is left behind. What depends on
 * numbers that only the running program knows becomes a question for it: here, whether `w` is a whole number.
 */
import {
  collectUses,
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrInstr,
  type IrInstrBufferGet,
  type IrInstrBufferSet,
  type IrInstrCall,
  type IrInstrVecGet,
  type IrInstrVecSet,
  type IrLabelId,
  type IrType,
  type IrValueId,
} from "../core/nodes.js";
import { irTypeEquals, irVal } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import { allocatesArray } from "./element-dependence.js";
import {
  addPolynomials,
  atomPolynomial,
  atomsOf,
  constantOf,
  constantPolynomial,
  multiplyPolynomials,
  type Polynomial,
  substitute,
} from "./integer-polynomial.js";
import { calledBy, costOf, type NumberFunctions, onlyComputes, UNKNOWN_PASSES } from "./number-functions.js";
import { doesNothingButCount, type LoopRange, loopRangeOf, REPEATABLE } from "./loop-range.js";
import { isWrittenFirst, seesLoop } from "./loop-slots.js";
import { type IrLoop, isIrLoop, type SlotDef, unguarded } from "./slot-ssa.js";

/**
 * What stays the same as long as the loop runs: what a slot holds in front of it, or a value. One that is computed in the
 * loop is computed from such values alone, by instructions that may as well run in front of it.
 */
export type LoopConstant = { readonly type: IrType } & (
  | { readonly value: IrValueId; readonly slot?: never }
  | { readonly value?: never; readonly slot: number }
);

export interface DivisibleLoop {
  readonly range: LoopRange;
  /** The first value of the counter, and the first one after it that has no pass. */
  readonly first: Polynomial;
  readonly end: Polynomial;
  /** The numbers that the atoms of the polynomials stand for. All have to be whole and not negative. */
  readonly numbers: ReadonlyMap<number, LoopConstant>;
  /** The passes are independent if each of these is greater than zero. */
  readonly positive: readonly Polynomial[];
  /** The passes are independent if the arrays of each pair are two. */
  readonly distinct: readonly (readonly [LoopConstant, LoopConstant])[];
  /** About how many simple instructions the whole loop runs. */
  readonly work: Polynomial;
}

const I32 = irVal({ kind: "i32" });

/** Less work than this never pays, however many threads wait for it. */
export const LEAST_WORK = 40_000;

/** An index has a handful. `p = p * (a + b)` over and over would double them with every step. */
const MOST_PRODUCTS = 32;

/** Greater numbers could wrap around as an `i32`. */
const LIMIT = 2 ** 31;

type Access = IrInstrVecGet | IrInstrVecSet | IrInstrBufferGet | IrInstrBufferSet;

const isElementAccess = (instr: IrInstr): instr is Access =>
  instr.kind === "vec.get" || instr.kind === "vec.set" || instr.kind === "buffer.get" || instr.kind === "buffer.set";

/** `loop`, when its passes are independent. */
export function divisibleLoop(
  loop: IrLoop,
  facts: SlotFacts,
  types: ReadonlyMap<IrValueId, IrType>,
  costOfCall: NumberFunctions,
): DivisibleLoop | undefined {
  const range = loopRangeOf(loop, facts);
  if (!range || !doesNothingButCount(loop, range.slot)) return undefined;
  if (!onlyStoresElements(loop, costOfCall) || !passesStartAfresh(loop, range, facts)) return undefined;
  return new Division(loop, range, facts, types, costOfCall).answer();
}

/** The passes compute, store elements and stay in the loop. */
function onlyStoresElements(loop: IrLoop, costOfCall: NumberFunctions): boolean {
  const labels = new Set<IrLabelId | undefined>();
  let allowed = true;
  forEachInstrDeep(loop, (instr) => {
    if (instr === loop) return;
    if (isIrLoop(instr)) labels.add(instr.loopLabel);
    if (instr.kind === "labeled.block") labels.add(instr.label);
  });
  forEachInstrDeep(loop, (instr) => {
    const callee = calledBy(instr);
    if (instr.kind === "br.label")
      allowed &&= labels.has(instr.label) || (instr.label === loop.loopLabel && instr.mode === "continue");
    else if (instr.kind === "vec.set") allowed &&= instr.inBounds === true;
    else if (callee !== undefined) allowed &&= costOfCall(callee) !== undefined;
    else allowed &&= MORE.has(instr.kind) || onlyComputes(instr);
  });
  return allowed;
}

/** What a pass may do beside computing. A global stays what it is: nothing here writes one. */
const MORE: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>(["buffer.get", "buffer.set", "global.get"]);

/** Every slot is written before it is read in each pass, and none is read behind the loop. */
function passesStartAfresh(loop: IrLoop, { slot }: LoopRange, { defs, ssa }: SlotFacts): boolean {
  const inside = new Set<IrInstr>();
  const written = new Set<number>();
  forEachInstrDeep(loop, (instr) => {
    inside.add(instr);
    if (instr.kind === "slot.write") written.add(instr.slotIndex);
  });
  for (const [value, def] of ssa.reaching) {
    const read = defs.get(value);
    if (read?.kind !== "slot.read" || !written.has(read.slotIndex)) continue;
    if (inside.has(read) ? read.slotIndex !== slot && !isWrittenFirst(def, loop) : seesLoop(def, loop, inside))
      return false;
  }
  return true;
}

/** A whole number, and how large anything can get that is computed on the way to it. */
interface Form {
  readonly value: Polynomial;
  readonly size: Polynomial;
}

/** The least and the greatest number that something can be. */
interface Extremes {
  readonly least: Polynomial;
  readonly greatest: Polynomial;
}

/** A loop whose bounds are known. */
interface Counted {
  /** By how much the counter has grown, as an atom. */
  readonly growth: number;
  readonly counter: Form;
  readonly first: Polynomial;
  readonly end: Polynomial;
  /** About how many, if any. */
  readonly passes: Polynomial;
}

/** The counters of the loops around a place, by the definition a read of them sees. */
type Counters = ReadonlyMap<SlotDef, Form>;

interface ElementAccess {
  readonly isStore: boolean;
  /** The name of a buffer, or an array that is the same in all passes. */
  readonly array: string | LoopConstant | undefined;
  readonly index: Form | undefined;
}

/** An index as `slope · growth + rest`. */
interface IndexParts {
  readonly slope: Polynomial;
  readonly rest: Polynomial;
}

function partsOf(index: Polynomial, growth: number): IndexParts | undefined {
  const slope = new Map<string, number>();
  const rest = new Map<string, number>();
  for (const [product, factor] of index) {
    const atoms = atomsOf(product);
    const others = atoms.filter((atom) => atom !== growth);
    if (atoms.length > others.length + 1) return undefined;
    (atoms.length > others.length ? slope : rest).set(others.join(), factor);
  }
  return { slope, rest };
}

const isSameArray = (left: LoopConstant | string, right: LoopConstant | string): boolean =>
  typeof left === "string" || typeof right === "string" ? left === right : keyOf(left) === keyOf(right);

const isAllocated = (def: IrInstr | undefined): boolean => def !== undefined && allocatesArray(def);

const keyOf = ({ value, slot }: LoopConstant): string => (value === undefined ? `slot ${slot}` : `value ${value}`);

const constantForm = (number: number): Form => ({
  value: constantPolynomial(number),
  size: constantPolynomial(Math.abs(number)),
});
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

/** The question whether passes of one loop are independent. */
class Division {
  readonly #loop: IrLoop;
  readonly #range: LoopRange;
  readonly #facts: SlotFacts;
  readonly #types: ReadonlyMap<IrValueId, IrType>;
  readonly #costOfCall: NumberFunctions;
  /** The loop's own instructions. */
  readonly #inside = new Set<IrInstr>();
  readonly #written = new Set<number>();
  #atoms = 0;
  readonly #numbers = new Map<string, LoopConstant & { readonly atom: number }>();
  /** By how much a counter grows, by its atom, in terms of what surrounds the loop. A loop inside has a greater atom. */
  readonly #growths = new Map<number, Extremes>();
  readonly #forms = new Map<IrValueId, Form>();
  readonly #stays = new Map<IrValueId, boolean>();
  readonly #reads = new Map<string, LoopConstant>();
  readonly #accesses: ElementAccess[] = [];
  readonly #positive = new Map<string, Polynomial>();
  readonly #distinct = new Map<string, readonly [LoopConstant, LoopConstant]>();
  #mayMeet = false;

  constructor(
    loop: IrLoop,
    range: LoopRange,
    facts: SlotFacts,
    types: ReadonlyMap<IrValueId, IrType>,
    costOfCall: NumberFunctions,
  ) {
    this.#loop = loop;
    this.#range = range;
    this.#facts = facts;
    this.#types = types;
    this.#costOfCall = costOfCall;
    forEachInstrDeep(loop, (instr) => {
      this.#inside.add(instr);
      if (instr.kind === "slot.write") this.#written.add(instr.slotIndex);
    });
  }

  answer(): DivisibleLoop | undefined {
    const { slot, header } = this.#range;
    const first = this.#formOfSlot(this.#range.first, { slot, type: I32 }, new Map());
    const outer = this.#enter(this.#range, first ?? this.#atomOf({ slot, type: I32 }), new Map());
    if (!outer) return undefined;
    const pass = this.#visit(this.#loop.body, new Map([[header, outer.counter]]));
    this.#keepApart(outer.growth);
    this.#mustBePositive(addPolynomials(outer.first, constantPolynomial(1)));
    const work = this.#extreme(multiplyPolynomials(outer.passes, pass), "greatest");
    if (this.#mayMeet || (constantOf(work) ?? LEAST_WORK) < LEAST_WORK) return undefined;
    return {
      range: this.#range,
      first: outer.first,
      end: outer.end,
      numbers: new Map([...this.#numbers.values()].map((constant) => [constant.atom, constant])),
      positive: [...this.#positive.values()],
      distinct: [...this.#distinct.values()],
      work,
    };
  }

  /** Begins to count, if the bounds of the loop are known. */
  #enter(range: LoopRange, first: Form | undefined, around: Counters): Counted | undefined {
    const bound = this.#formOf(range.bound, around);
    if (!first || !bound) return undefined;
    const end = range.inclusive ? combined(bound, constantForm(1), 1) : bound;
    for (const { size } of [first, end]) this.#mustFit(size);
    const growth = this.#atoms++;
    const atom = { value: atomPolynomial(growth), size: atomPolynomial(growth) };
    const whole = addPolynomials(end.value, first.value, -1);
    this.#growths.set(growth, { least: new Map(), greatest: addPolynomials(whole, constantPolynomial(-1)) });
    return {
      growth,
      counter: combined(first, atom, 1),
      first: first.value,
      end: end.value,
      passes: multiplyPolynomials(whole, constantPolynomial(1 / range.step)),
    };
  }

  /** Notes the elements that `buffer` touches, and answers about how many instructions a run of it takes. */
  #visit(buffer: readonly IrInstr[], counters: Counters): Polynomial {
    let cost: Polynomial = new Map();
    const add = (more: Polynomial): void => {
      cost = addPolynomials(cost, more);
    };
    for (const instr of buffer) {
      if (isElementAccess(instr)) this.#note(instr, counters);
      if (instr.kind === "call") this.#noteCall(instr);
      if (isIrLoop(instr)) add(this.#visitLoop(instr, counters));
      else forEachNestedBuffer(instr, (nested) => add(this.#visit(nested, counters)));
      const callee = calledBy(instr);
      add(constantPolynomial(callee === undefined ? costOf(instr) : this.#costOfCall(callee)!));
    }
    return cost;
  }

  #visitLoop(loop: IrLoop, counters: Counters): Polynomial {
    const range = loopRangeOf(loop, this.#facts);
    const first = range && this.#formOfSlot(range.first, { slot: range.slot, type: I32 }, counters);
    const entered = range && this.#enter(range, first, counters);
    const inBody: Counters = entered ? new Map([...counters, [range.header, entered.counter]]) : counters;
    // The counter may stand at the bound where the condition runs, and one step further where the update does.
    let pass = addPolynomials(this.#visit(loop.cond, counters), this.#visit(loop.body, inBody));
    if (loop.kind === "for.loop") pass = addPolynomials(pass, this.#visit(loop.update, counters));
    return multiplyPolynomials(entered?.passes ?? constantPolynomial(UNKNOWN_PASSES), pass);
  }

  #note(access: Access, counters: Counters): void {
    this.#accesses.push({
      isStore: access.kind === "vec.set" || access.kind === "buffer.set",
      array: access.kind === "vec.get" || access.kind === "vec.set" ? this.#constantOf(access.vec) : access.buffer.id,
      index: this.#formOf(access.index, counters),
    });
  }

  /** The function may read any element of the arrays that it gets. */
  #noteCall({ args }: IrInstrCall): void {
    for (const arg of args)
      if (this.#types.get(arg)!.kind === "vec")
        this.#accesses.push({ isStore: false, array: this.#constantOf(arg), index: undefined });
  }

  /** Finds out what has to hold so that no pass reads or stores an element that another one stores. */
  #keepApart(growth: number): void {
    for (const [place, store] of this.#accesses.entries()) {
      if (!store.isStore) continue;
      for (const [otherPlace, other] of this.#accesses.entries())
        if (!other.isStore || otherPlace >= place) this.#keepTwoApart(store, other, growth);
    }
  }

  #keepTwoApart(store: ElementAccess, other: ElementAccess, growth: number): void {
    if (store.array === undefined || other.array === undefined) {
      this.#mayMeet = true;
      return;
    }
    if (!isSameArray(store.array, other.array)) {
      this.#mustDiffer(store.array, other.array);
      return;
    }
    const mine = store.index && partsOf(store.index.value, growth);
    const others = other.index && partsOf(other.index.value, growth);
    if (!mine || !others || !this.#growAlike(mine.slope, others.slope)) {
      this.#mayMeet = true;
      return;
    }
    // One pass further, the index is greater by more than what the rest of it can take back.
    const perPass = multiplyPolynomials(mine.slope, constantPolynomial(this.#range.step));
    for (const [high, low] of [
      [mine.rest, others.rest],
      [others.rest, mine.rest],
    ] as const) {
      const reach = addPolynomials(this.#extreme(high, "greatest"), this.#extreme(low, "least"), -1);
      this.#mustBePositive(addPolynomials(perPass, reach, -1));
    }
    for (const { size } of [store.index!, other.index!]) this.#mustFit(size);
  }

  #mustFit(size: Polynomial): void {
    this.#mustBePositive(addPolynomials(constantPolynomial(LIMIT), this.#extreme(size, "greatest"), -1));
  }

  /** Both indexes grow by the same with each pass, wherever the loops inside stand. */
  #growAlike(mine: Polynomial, others: Polynomial): boolean {
    const stays = [...mine.keys()].every((product) => !atomsOf(product).some((atom) => this.#growths.has(atom)));
    return stays && addPolynomials(mine, others, -1).size === 0;
  }

  #mustDiffer(store: LoopConstant | string, other: LoopConstant | string): void {
    // A buffer is only ever used by its name.
    if (typeof store === "string" || typeof other === "string" || !irTypeEquals(store.type, other.type)) return;
    if (![store, other].every(({ value }) => value !== undefined && isAllocated(this.#facts.defs.get(value))))
      this.#distinct.set(`${keyOf(store)} ${keyOf(other)}`, [store, other]);
  }

  /** Leaves to the running program what the compiler cannot tell. */
  #mustBePositive(number: Polynomial): void {
    const known = constantOf(number);
    if (known === undefined) this.#positive.set(JSON.stringify([...number]), number);
    else this.#mayMeet ||= !(known > 0);
  }

  /** The greatest or least value that `form` has in any pass of the loops around it. */
  #extreme(form: Polynomial, which: keyof Extremes): Polynomial {
    const opposite = which === "greatest" ? "least" : "greatest";
    let extreme = form;
    for (const [growth, extremes] of [...this.#growths].reverse())
      extreme = substitute(extreme, growth, (isPositive) => extremes[isPositive ? which : opposite]);
    return extreme;
  }

  /** `value` as a sum of products of counters and of what stays the same in the loop. */
  #formOf(value: IrValueId, counters: Counters): Form | undefined {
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
    if (def && this.#inside.has(def)) {
      if (def.kind === "slot.read") {
        const place = { slot: def.slotIndex, type: this.#types.get(value)! };
        return this.#formOfSlot(this.#facts.ssa.reaching.get(value)!, place, counters);
      }
      const parts = this.#formOfOperation(def, counters);
      if (parts) return parts;
    }
    const constant = this.#constantOf(value);
    return constant && this.#atomOf(constant);
  }

  #formOfOperation(def: IrInstr, counters: Counters): Form | undefined {
    if (def.kind === "unary" && KEEPS_WHOLE.has(def.op)) return this.#formOf(def.rand, counters);
    if (def.kind !== "binary") return undefined;
    const operation = ARITHMETIC.get(def.op);
    const left = operation && this.#formOf(def.lhs, counters);
    const right = left && this.#formOf(def.rhs, counters);
    return right && operation!(left, right);
  }

  #formOfSlot(def: SlotDef, place: LoopConstant & { readonly slot: number }, counters: Counters): Form | undefined {
    const seen = unguarded(def);
    const counter = counters.get(seen);
    if (counter) return counter;
    if (seen.kind === "write") {
      const { write } = seen;
      if (this.#inside.has(write) || this.#facts.defs.get(write.value)?.kind === "const")
        return this.#formOf(write.value, counters);
    }
    return this.#written.has(place.slot) ? undefined : this.#atomOf(place);
  }

  #atomOf(constant: LoopConstant): Form {
    const key = keyOf(constant);
    if (!this.#numbers.has(key)) this.#numbers.set(key, { ...constant, atom: this.#atoms++ });
    const { atom } = this.#numbers.get(key)!;
    return { value: atomPolynomial(atom), size: atomPolynomial(atom) };
  }

  /** What `value` is in all passes, if it is the same in them. */
  #constantOf(value: IrValueId): LoopConstant | undefined {
    const def = this.#facts.defs.get(value);
    const type = this.#types.get(value)!;
    if (def?.kind !== "slot.read" || !this.#inside.has(def))
      return this.#staysTheSame(value) ? this.#firstLike({ value, type }, def) : undefined;
    if (!this.#written.has(def.slotIndex)) return { slot: def.slotIndex, type };
    const seen = unguarded(this.#facts.ssa.reaching.get(value)!);
    return seen.kind === "write" ? this.#constantOf(seen.write.value) : undefined;
  }

  /** What `constant` is in all passes was read before, if it is a global or the length of an array. */
  #firstLike(constant: LoopConstant, def: IrInstr | undefined): LoopConstant {
    let read: string | undefined;
    if (def?.kind === "global.get") read = def.target.binding.bindingId;
    if (def?.kind === "vec.len") read = `length of ${keyOf(this.#constantOf(def.vec)!)}`;
    if (read === undefined || !this.#inside.has(def!)) return constant;
    const first = this.#reads.get(read) ?? constant;
    this.#reads.set(read, first);
    return first;
  }

  #staysTheSame(value: IrValueId): boolean {
    const def = this.#facts.defs.get(value);
    if (!def || !this.#inside.has(def)) return true;
    let stays = this.#stays.get(value);
    if (stays === undefined) {
      stays =
        def.kind === "slot.read"
          ? !this.#written.has(def.slotIndex)
          : REPEATABLE.has(def.kind) && collectUses(def).every((operand) => this.#staysTheSame(operand));
      this.#stays.set(value, stays);
    }
    return stays;
  }
}
