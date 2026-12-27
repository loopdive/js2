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
  flatMapArray,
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
  mapNestedBuffers,
} from "../core/nodes.js";
import { type IrNumberBuffer, typedArrayType } from "../core/number-buffers.js";
import { asVal, irTypeEquals } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import { allocatesArray } from "./element-dependence.js";
import {
  addPolynomials,
  atomsOf,
  constantOf,
  constantPolynomial,
  multiplyPolynomials,
  type Polynomial,
} from "./integer-polynomial.js";
import { keyOf, type LoopConstant, LoopConstants } from "./loop-constants.js";
import { type Counters, type Form, LoopForms } from "./loop-forms.js";
import { LoopReads } from "./loop-reads.js";
import { isWrittenFirst, seesLoop } from "./loop-slots.js";
import { calledBy, costOf, type NumberFunctions, onlyComputes, UNKNOWN_PASSES } from "./number-functions.js";
import { type LoopRange, loopRangeOf, onlyCounts, REPEATABLE } from "./loop-range.js";
import { type IrLoop, isIrLoop } from "./slot-ssa.js";

/** An array that is the same in all passes. */
export type LoopArray = IrNumberBuffer | LoopConstant;

export const isBuffer = (array: LoopArray): array is IrNumberBuffer => "element" in array;

/** What each pass does, and what is done in front of them. */
interface LoopParts {
  readonly range: LoopRange;
  readonly constants: LoopConstants;
  readonly reads: LoopReads;
  /** The loop without its `reads`. */
  readonly passes: IrLoop;
}

export interface DivisibleLoop extends LoopParts {
  /** The first value of the counter, and the first one after it that has no pass. */
  readonly first: Polynomial;
  readonly end: Polynomial;
  /** The numbers that the atoms of the polynomials stand for. All have to be whole and not negative. */
  readonly numbers: ReadonlyMap<number, LoopConstant>;
  /** The passes are independent if each of these is greater than zero. */
  readonly positive: readonly Polynomial[];
  /** The passes are independent if the arrays of each pair are two. */
  readonly distinct: readonly (readonly [LoopArray, LoopArray])[];
  /** About how many simple instructions the whole loop runs. */
  readonly work: Polynomial;
}

type Access = IrInstrVecGet | IrInstrVecSet | IrInstrBufferGet | IrInstrBufferSet;

const isLoad = (instr: IrInstr): instr is IrInstrVecGet | IrInstrBufferGet =>
  instr.kind === "vec.get" || instr.kind === "buffer.get";
const isStore = (instr: IrInstr): instr is IrInstrVecSet | IrInstrBufferSet =>
  instr.kind === "vec.set" || instr.kind === "buffer.set";

/** Less work than this never pays, however many threads wait for it. */
export const LEAST_WORK = 40_000;

/** A counter that takes greater steps has few passes. */
const GREATEST_STEP = 2 ** 16;

/** Greater numbers could wrap around as an `i32` when the counter stands one step behind the end. */
const LIMIT = 2 ** 31 - GREATEST_STEP;

/** `loop`, when its passes are independent. */
export function divisibleLoop(
  loop: IrLoop,
  facts: SlotFacts,
  types: ReadonlyMap<IrValueId, IrType>,
  costOfCall: NumberFunctions,
): DivisibleLoop | undefined {
  const range = loopRangeOf(loop, facts);
  if (!range || range.step > GREATEST_STEP) return undefined;
  const constants = new LoopConstants(loop, facts, types);
  const reads = new LoopReads(loop, constants, facts);
  const passes = withoutInstructions(loop, reads.instructions);
  if (!onlyCounts(passes, range, REPEATABLE) || !onlyStoresElements(passes, costOfCall)) return undefined;
  if (!passesStartAfresh(loop, range, constants, facts)) return undefined;
  return new Division(loop, { range, constants, reads, passes }, facts, types, costOfCall).answer();
}

function withoutInstructions(loop: IrLoop, left: ReadonlySet<IrInstr>): IrLoop {
  const without = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => (left.has(instr) ? [] : mapNestedBuffers(instr, without)));
  return mapNestedBuffers(loop, without) as IrLoop;
}

/**
 * The passes compute, store elements and stay in the loop. One that stores none has no use, and a function with such a
 * loop would count as one that only computes: a pass of another divided loop could call it, and open a loop in a loop.
 */
function onlyStoresElements(loop: IrLoop, costOfCall: NumberFunctions): boolean {
  const labels = new Set<IrLabelId | undefined>();
  let allowed = true;
  let stores = false;
  forEachInstrDeep(loop, (instr) => {
    if (instr === loop) return;
    if (isIrLoop(instr)) labels.add(instr.loopLabel);
    if (instr.kind === "labeled.block") labels.add(instr.label);
  });
  forEachInstrDeep(loop, (instr) => {
    const callee = calledBy(instr);
    if (instr.kind === "br.label")
      allowed &&= labels.has(instr.label) || (instr.label === loop.loopLabel && instr.mode === "continue");
    else if (isStore(instr)) {
      stores = true;
      allowed &&= instr.kind === "buffer.set" || instr.inBounds === true;
    } else if (callee !== undefined) allowed &&= costOfCall(callee) !== undefined;
    else allowed &&= instr.kind === "buffer.get" || onlyComputes(instr);
  });
  return allowed && stores;
}

/** Every slot is written before it is read in each pass, and none is read behind the loop. */
function passesStartAfresh(
  loop: IrLoop,
  { slot }: LoopRange,
  { inside, written }: LoopConstants,
  { defs, ssa }: SlotFacts,
): boolean {
  for (const [value, def] of ssa.reaching) {
    const read = defs.get(value);
    if (read?.kind !== "slot.read" || !written.has(read.slotIndex)) continue;
    if (inside.has(read) ? read.slotIndex !== slot && !isWrittenFirst(def, loop) : seesLoop(def, loop, inside))
      return false;
  }
  return true;
}

interface ElementAccess {
  readonly isStore: boolean;
  readonly array: LoopArray | undefined;
  readonly index: Form | undefined;
}

/** An index as `slope · growth + rest`, where the loops inside decide how large the rest is. */
interface IndexParts {
  readonly slope: Polynomial;
  readonly least: Polynomial;
  readonly greatest: Polynomial;
}

const nameOf = (array: LoopArray): string => (isBuffer(array) ? `buffer ${array.id}` : keyOf(array));
/** What an array holds. Whether a value can also be null says nothing about which array it is. */
function elementTypeOf(array: LoopArray): IrType {
  const type = isBuffer(array) ? typedArrayType(array) : array.type;
  return type.kind === "vec" ? type.elementType : type;
}

/** The question whether passes of one loop are independent. */
class Division {
  /** With its reads: the facts are about these instructions. */
  readonly #loop: IrLoop;
  readonly #parts: LoopParts;
  readonly #facts: SlotFacts;
  readonly #types: ReadonlyMap<IrValueId, IrType>;
  readonly #costOfCall: NumberFunctions;
  readonly #forms: LoopForms;
  readonly #accesses: ElementAccess[] = [];
  readonly #indexes = new Map<ElementAccess, IndexParts | undefined>();
  readonly #positive = new Map<string, Polynomial>();
  readonly #distinct = new Map<string, readonly [LoopArray, LoopArray]>();
  #mayMeet = false;

  constructor(
    loop: IrLoop,
    parts: LoopParts,
    facts: SlotFacts,
    types: ReadonlyMap<IrValueId, IrType>,
    costOfCall: NumberFunctions,
  ) {
    this.#loop = loop;
    this.#parts = parts;
    this.#facts = facts;
    this.#types = types;
    this.#costOfCall = costOfCall;
    this.#forms = new LoopForms(facts, types, parts.constants);
  }

  answer(): DivisibleLoop | undefined {
    const { range } = this.#parts;
    const outer = this.#forms.countOuter(range);
    if (!outer) return undefined;
    const { growth, counter, first, end, passes } = outer;
    this.#mustFit(first, end);
    const pass = this.#visit(this.#loop.body, new Map([[range.header, counter]]));
    this.#keepApart(growth);
    this.#mustBePositive(addPolynomials(first.value, constantPolynomial(1)));
    // Without passes, those of the loops inside could be fewer than none too, and their product a large number.
    this.#mustBePositive(addPolynomials(end.value, first.value, -1));
    const work = this.#forms.extreme(multiplyPolynomials(passes, pass), "greatest");
    if (this.#mayMeet || (constantOf(work) ?? LEAST_WORK) < LEAST_WORK) return undefined;
    return {
      ...this.#parts,
      first: first.value,
      end: end.value,
      numbers: this.#forms.numbers(),
      positive: [...this.#positive.values()],
      distinct: [...this.#distinct.values()],
      work,
    };
  }

  /** Notes the elements that `buffer` touches, and answers about how many instructions a run of it takes. */
  #visit(buffer: readonly IrInstr[], counters: Counters): Polynomial {
    let cost: Polynomial = new Map();
    const add = (more: Polynomial): void => {
      cost = addPolynomials(cost, more);
    };
    for (const instr of buffer) {
      if (this.#parts.reads.instructions.has(instr)) continue;
      if (isLoad(instr) || isStore(instr)) this.#note(instr, counters);
      if (instr.kind === "call") this.#noteCall(instr);
      if (isIrLoop(instr)) add(this.#visitLoop(instr, counters));
      else forEachNestedBuffer(instr, (nested) => add(this.#visit(nested, counters)));
      add(constantPolynomial(costOf(instr, this.#costOfCall)));
    }
    return cost;
  }

  #visitLoop(loop: IrLoop, counters: Counters): Polynomial {
    const range = loopRangeOf(loop, this.#facts);
    const counted = range && this.#forms.countInner(range, counters);
    if (counted) this.#mustFit(counted.first, counted.end);
    const inBody: Counters = counted ? new Map([...counters, [range.header, counted.counter]]) : counters;
    // The counter may stand at the bound where the condition runs, and one step further where the update does.
    let pass = addPolynomials(this.#visit(loop.cond, counters), this.#visit(loop.body, inBody));
    if (loop.kind === "for.loop") pass = addPolynomials(pass, this.#visit(loop.update, counters));
    return multiplyPolynomials(counted?.passes ?? constantPolynomial(UNKNOWN_PASSES), pass);
  }

  #note(access: Access, counters: Counters): void {
    this.#accesses.push({
      isStore: isStore(access),
      array: "vec" in access ? this.#arrayOf(access.vec) : access.buffer,
      index: this.#forms.of(access.index, counters),
    });
  }

  /** The function may read any element of the arrays that it gets, and of those that are elements of them. */
  #noteCall({ args }: IrInstrCall): void {
    for (const arg of args) {
      const type = this.#types.get(arg)!;
      if (type.kind !== "vec") continue;
      const array = asVal(type.elementType) ? this.#arrayOf(arg) : undefined;
      this.#accesses.push({ isStore: false, array, index: undefined });
    }
  }

  #arrayOf(vec: IrValueId): LoopArray | undefined {
    const def = this.#facts.defs.get(vec);
    return def?.kind === "buffer.value" ? def.buffer : this.#parts.constants.of(vec);
  }

  /** Finds out what has to hold so that no pass reads or stores an element that another one stores. */
  #keepApart(growth: number): void {
    for (const [place, store] of this.#accesses.entries()) {
      if (!store.isStore) continue;
      for (const [otherPlace, other] of this.#accesses.entries())
        if (this.#mayMeet) return;
        else if (!other.isStore || otherPlace >= place) this.#keepTwoApart(store, other, growth);
    }
  }

  #keepTwoApart(store: ElementAccess, other: ElementAccess, growth: number): void {
    if (store.array === undefined || other.array === undefined) {
      this.#mayMeet = true;
      return;
    }
    if (nameOf(store.array) !== nameOf(other.array)) {
      this.#mustDiffer(store.array, other.array);
      return;
    }
    const mine = this.#partsOf(store, growth);
    const others = this.#partsOf(other, growth);
    if (!mine || !others || addPolynomials(mine.slope, others.slope, -1).size > 0) {
      this.#mayMeet = true;
      return;
    }
    // One pass further, the index is greater by more than what the rest of it can take back.
    const perPass = multiplyPolynomials(mine.slope, constantPolynomial(this.#parts.range.step));
    for (const [{ greatest }, { least }] of [
      [mine, others],
      [others, mine],
    ] as const)
      this.#mustBePositive(addPolynomials(perPass, addPolynomials(greatest, least, -1), -1));
  }

  /** The index of `access`, if it grows by the same with each pass, wherever the loops inside stand. */
  #partsOf(access: ElementAccess, growth: number): IndexParts | undefined {
    if (!this.#indexes.has(access)) this.#indexes.set(access, access.index && this.#split(access.index, growth));
    return this.#indexes.get(access);
  }

  #split(index: Form, growth: number): IndexParts | undefined {
    const slope = new Map<string, number>();
    const rest = new Map<string, number>();
    for (const [product, factor] of index.value) {
      const atoms = atomsOf(product);
      const others = atoms.filter((atom) => atom !== growth);
      const grows = atoms.length > others.length;
      if (grows && (atoms.length > others.length + 1 || others.some((atom) => this.#forms.isGrowth(atom))))
        return undefined;
      (grows ? slope : rest).set(others.join(), factor);
    }
    this.#mustFit(index);
    return { slope, least: this.#forms.extreme(rest, "least"), greatest: this.#forms.extreme(rest, "greatest") };
  }

  #mustFit(...forms: readonly Form[]): void {
    for (const { size } of forms)
      this.#mustBePositive(addPolynomials(constantPolynomial(LIMIT), this.#forms.extreme(size, "greatest"), -1));
  }

  #mustDiffer(store: LoopArray, other: LoopArray): void {
    const arrays = [store, other] as const;
    if (!irTypeEquals(elementTypeOf(store), elementTypeOf(other)) || arrays.every((array) => this.#isKnown(array)))
      return;
    // The program has no value that is this buffer, so the other array is none.
    if (arrays.some((array) => isBuffer(array) && !array.isValue)) return;
    this.#distinct.set(arrays.map(nameOf).sort().join(), arrays);
  }

  /** Whether `array` is one that the compiler tells from all others. */
  #isKnown(array: LoopArray): boolean {
    if (isBuffer(array)) return true;
    const def = array.value === undefined ? undefined : this.#facts.defs.get(array.value);
    return def !== undefined && allocatesArray(def);
  }

  /** Leaves to the running program what the compiler cannot tell. */
  #mustBePositive(number: Polynomial): void {
    const known = constantOf(number);
    if (known === undefined) this.#positive.set(JSON.stringify([...number]), number);
    else this.#mayMeet ||= !(known > 0);
  }
}
