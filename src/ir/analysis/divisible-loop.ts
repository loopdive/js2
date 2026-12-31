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
import { asVal } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import {
  addPolynomials,
  atomsOf,
  constantOf,
  constantPolynomial,
  multiplyPolynomials,
  type Polynomial,
} from "./integer-polynomial.js";
import { type EntryConditions, GREATEST_STEP, type LoopArray, LoopConditions } from "./loop-conditions.js";
import { LoopConstants } from "./loop-constants.js";
import type { Counters, Form } from "./loop-forms.js";
import { withoutInstructions } from "./loop-copies.js";
import { LoopReads } from "./loop-reads.js";
import { isWrittenFirst, seesLoop } from "./loop-slots.js";
import { costOf, mayBeInPass, type NumberFunctions, UNKNOWN_PASSES } from "./number-functions.js";
import { type LoopRange, loopRangeOf, onlyCounts, REPEATABLE } from "./loop-range.js";
import { type IrLoop, isIrLoop } from "./slot-ssa.js";

/** What each pass does, and what is done in front of them. */
interface LoopParts {
  readonly range: LoopRange;
  readonly constants: LoopConstants;
  readonly reads: LoopReads;
  /** The loop without its `reads`. */
  readonly passes: IrLoop;
}

/** The passes are independent if the conditions hold. */
export interface DivisibleLoop extends LoopParts, EntryConditions {
  /** The first value of the counter, and the first one after it that has no pass. */
  readonly first: Polynomial;
  readonly end: Polynomial;
  /** About how many simple instructions the whole loop runs. */
  readonly work: Polynomial;
}

type Access = IrInstrVecGet | IrInstrVecSet | IrInstrBufferGet | IrInstrBufferSet;

const isLoad = (instr: IrInstr): instr is IrInstrVecGet | IrInstrBufferGet =>
  instr.kind === "vec.get" || instr.kind === "buffer.get";
export const isStore = (instr: IrInstr): instr is IrInstrVecSet | IrInstrBufferSet =>
  instr.kind === "vec.set" || instr.kind === "buffer.set";

export const isAccess = (instr: IrInstr): instr is Access => isLoad(instr) || isStore(instr);

/** Less work than this never pays, however many threads wait for it. */
export const LEAST_WORK = 40_000;

/** `loop`, when its passes are independent. */
export function divisibleLoop(
  loop: IrLoop,
  facts: SlotFacts,
  types: ReadonlyMap<IrValueId, IrType>,
  costOfCall: NumberFunctions,
): DivisibleLoop | undefined {
  const range = loopRangeOf(loop, facts);
  if (!range || range.step > GREATEST_STEP) return undefined;
  const constants = new LoopConstants(loop, facts, types, costOfCall);
  const reads = new LoopReads(loop, constants, facts, types);
  const passes = withoutInstructions(loop, reads.instructions);
  if (!onlyCounts(passes, range, REPEATABLE) || !onlyStoresElements(passes, costOfCall)) return undefined;
  if (!passesStartAfresh(loop, range, constants, facts)) return undefined;
  return new Division(loop, { range, constants, reads, passes }, facts, types, costOfCall).answer();
}

/**
 * The passes compute, store elements and stay in the loop. One that stores none has no use, and a function with such a
 * loop would count as one that only computes: a pass of another divided loop could call it, and open a loop in a loop.
 */
export function onlyStoresElements(loop: IrLoop, costOfCall: NumberFunctions): boolean {
  const labels = new Set<IrLabelId | undefined>();
  let allowed = true;
  let stores = false;
  forEachInstrDeep(loop, (instr) => {
    if (instr === loop) return;
    if (isIrLoop(instr)) labels.add(instr.loopLabel);
    if (instr.kind === "labeled.block") labels.add(instr.label);
  });
  forEachInstrDeep(loop, (instr) => {
    allowed &&= mayBeInPass(instr, costOfCall);
    if (instr.kind === "br.label")
      allowed &&= labels.has(instr.label) || (instr.label === loop.loopLabel && instr.mode === "continue");
    if (!isStore(instr)) return;
    stores = true;
    allowed &&= instr.kind === "buffer.set" || instr.inBounds === true;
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

/** The question whether passes of one loop are independent. */
class Division {
  /** With its reads: the facts are about these instructions. */
  readonly #loop: IrLoop;
  readonly #parts: LoopParts;
  readonly #types: ReadonlyMap<IrValueId, IrType>;
  readonly #costOfCall: NumberFunctions;
  readonly #conditions: LoopConditions;
  readonly #accesses: ElementAccess[] = [];
  readonly #indexes = new Map<ElementAccess, IndexParts | undefined>();

  constructor(
    loop: IrLoop,
    parts: LoopParts,
    facts: SlotFacts,
    types: ReadonlyMap<IrValueId, IrType>,
    costOfCall: NumberFunctions,
  ) {
    this.#loop = loop;
    this.#parts = parts;
    this.#types = types;
    this.#costOfCall = costOfCall;
    this.#conditions = new LoopConditions(parts.constants, facts, types);
  }

  answer(): DivisibleLoop | undefined {
    const { range } = this.#parts;
    const conditions = this.#conditions;
    const outer = conditions.enterOuter(range);
    if (!outer) return undefined;
    const { growth, counter, first, end, passes } = outer;
    const pass = this.#visit(this.#loop.body, new Map([[range.header, counter]]));
    this.#keepApart(growth);
    conditions.mustBePositive(addPolynomials(first.value, constantPolynomial(1)));
    // Without passes, those of the loops inside could be fewer than none too, and their product a large number.
    conditions.mustBePositive(addPolynomials(end.value, first.value, -1));
    const work = conditions.forms.extreme(multiplyPolynomials(passes, pass), "greatest");
    if (!conditions.canHold || (constantOf(work) ?? LEAST_WORK) < LEAST_WORK) return undefined;
    return { ...this.#parts, ...conditions.answer(), first: first.value, end: end.value, work };
  }

  /** Notes the elements that `buffer` touches, and answers about how many instructions a run of it takes. */
  #visit(buffer: readonly IrInstr[], counters: Counters): Polynomial {
    let cost: Polynomial = new Map();
    const add = (more: Polynomial): void => {
      cost = addPolynomials(cost, more);
    };
    for (const instr of buffer) {
      if (this.#parts.reads.instructions.has(instr)) continue;
      if (isAccess(instr)) this.#note(instr, counters);
      if (instr.kind === "call") this.#noteCall(instr);
      if (isIrLoop(instr)) add(this.#visitLoop(instr, counters));
      else forEachNestedBuffer(instr, (nested) => add(this.#visit(nested, counters)));
      add(constantPolynomial(costOf(instr, this.#costOfCall)));
    }
    return cost;
  }

  #visitLoop(loop: IrLoop, counters: Counters): Polynomial {
    const { counted, counters: inBody } = this.#conditions.enterInner(loop, counters);
    // The counter may stand at the bound where the condition runs, and one step further where the update does.
    let pass = addPolynomials(this.#visit(loop.cond, counters), this.#visit(loop.body, inBody));
    if (loop.kind === "for.loop") pass = addPolynomials(pass, this.#visit(loop.update, counters));
    return multiplyPolynomials(counted?.passes ?? constantPolynomial(UNKNOWN_PASSES), pass);
  }

  #note(access: Access, counters: Counters): void {
    this.#accesses.push({
      isStore: isStore(access),
      array: this.#conditions.arrayAt(access),
      index: this.#conditions.forms.of(access.index, counters),
    });
  }

  /** The function may read any element of the arrays that it gets, and of those that are elements of them. */
  #noteCall({ args }: IrInstrCall): void {
    for (const arg of args) {
      const type = this.#types.get(arg)!;
      if (type.kind !== "vec") continue;
      const array = asVal(type.elementType) ? this.#conditions.arrayOf(arg) : undefined;
      this.#accesses.push({ isStore: false, array, index: undefined });
    }
  }

  /** Finds out what has to hold so that no pass reads or stores an element that another one stores. */
  #keepApart(growth: number): void {
    for (const [place, store] of this.#accesses.entries()) {
      if (!store.isStore) continue;
      for (const [otherPlace, other] of this.#accesses.entries())
        if (!this.#conditions.canHold) return;
        else if (!other.isStore || otherPlace >= place) this.#keepTwoApart(store, other, growth);
    }
  }

  #keepTwoApart(store: ElementAccess, other: ElementAccess, growth: number): void {
    if (!this.#conditions.areOne(store.array, other.array)) return;
    const mine = this.#partsOf(store, growth);
    const others = this.#partsOf(other, growth);
    if (!mine || !others || addPolynomials(mine.slope, others.slope, -1).size > 0) {
      this.#conditions.neverHold();
      return;
    }
    // One pass further, the index is greater by more than what the rest of it can take back.
    const perPass = multiplyPolynomials(mine.slope, constantPolynomial(this.#parts.range.step));
    for (const [{ greatest }, { least }] of [
      [mine, others],
      [others, mine],
    ] as const)
      this.#conditions.mustBePositive(addPolynomials(perPass, addPolynomials(greatest, least, -1), -1));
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
      if (grows && (atoms.length > others.length + 1 || others.some((atom) => this.#conditions.forms.isGrowth(atom))))
        return undefined;
      (grows ? slope : rest).set(others.join(), factor);
    }
    this.#conditions.mustFit(index);
    return {
      slope,
      least: this.#conditions.forms.extreme(rest, "least"),
      greatest: this.#conditions.forms.extreme(rest, "greatest"),
    };
  }
}
