// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9050, ADR-0023 decision B) A loop in two copies behind one test of the values that come in:
 *
 *     if (x and y hold Numbers) { copy of the loop, x and y as f64; x, y = their boxes } else { the loop as it was }
 *
 * `analysis/number-loops.ts` proves that the first copy never meets anything but Numbers in them. The test runs once,
 * before anything of the loop does, so a value of another kind takes the general copy from the start. A loop that is
 * known to begin with Numbers has the first copy alone.
 *
 * (#9074) A loop that only reads takes the elements of its arrays as Numbers too. It has one more copy in front, which
 * is left at the first element that is none, and the loop begins again as if that copy had never run. (#10125) The copy
 * writes to variables of its own, so its counter may be an i32 where the general loop's may not:
 *
 *     if (a is dense or typed) { copy, `a[i]` as f64; done = 1 }  if (done) { other variables = the copy's } else { the loop }
 *
 * (#9680) A loop that writes elements too cannot begin again. Its one copy runs where every array is a typed array.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { convertedToNumber, dynamicOperationOf } from "../analysis/dynamic-operations.js";
import { instructionsOf } from "../analysis/loop-constants.js";
import { CopyBudget, LabelRanges, LoopCopy, OwnSlots, sizeOf } from "../analysis/loop-copies.js";
import { outlives } from "../analysis/loop-slots.js";
import { numberLoopOf, type NumberLoop, type NumberLoopFacts } from "../analysis/number-loops.js";
import { isIrLoop, slotSsaOf, type IrLoop } from "../analysis/slot-ssa.js";
import type { ArrayWrite, SteadySource } from "../analysis/steady-array-reads.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { forEachInstr, irValueTypes } from "../analysis/value-types.js";
import {
  flatMapArray,
  forEachInstrDeep,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { labeledBlock, leave, readSlot, statementIf, writeSlot } from "../core/statements.js";
import { irDynamic, type IrType } from "../core/types.js";
import type { OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { i32Const } from "./dynamic-value-chains.js";
import { booleanOf, F64, I32, numberConst } from "./dynamic-value-types.js";
import { boxedNumber, EntryTests, unboxedNumber } from "./entry-tests.js";

export function guardNumberLoops(
  fn: IrFunction,
  allocations: AllocSiteRegistry,
  holdsTypedArrays: boolean,
): IrFunction {
  const ssa = holdsDynamicLoop(fn) ? slotSsaOf(fn) : undefined;
  if (!ssa) return fn;
  const slotReads = new Map<number, number>();
  forEachInstr(fn, (instr) => {
    if (instr.kind === "slot.read") slotReads.set(instr.slotIndex, (slotReads.get(instr.slotIndex) ?? 0) + 1);
  });
  const facts: NumberLoopFacts = {
    defs: definitionsOf(fn),
    types: irValueTypes(fn),
    ssa,
    slotReads,
    holdsTypedArrays,
  };
  const budget = new CopyBudget();
  const planner = (takesElements: boolean): PlanOf => {
    const plans = new Map<IrLoop, NumberLoop | undefined>();
    return (loop) => {
      if (!plans.has(loop))
        plans.set(loop, budget.allows(sizeOf(loop)) ? numberLoopOf(loop, facts, takesElements) : undefined);
      return plans.get(loop);
    };
  };
  const [withElements, withoutElements] = [planner(true), planner(false)];
  const copies = new LoopCopies(fn, facts, allocations);

  /** The loops of `buffer`, the outer one first, unless a loop in it has more to gain. */
  const rewrite = (buffer: readonly IrInstr[], planOf: PlanOf): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      // A handler would read the variables that the copy keeps to itself.
      if (instr.kind === "try") return instr;
      const plan = isIrLoop(instr) ? planOf(instr) : undefined;
      if (
        !plan ||
        loopsIn(instr).some((inner) => gainOf(planOf(inner)) > gainOf(plan)) ||
        !budget.take(sizeOf(plan.loop))
      )
        return mapNestedBuffers(instr, (nested) => rewrite(nested, planOf));
      if (!plan.arrays) return copies.guarded(plan, () => [plan.loop]);
      // Where an element is no Number, the variables may still be.
      const general = () => rewrite([plan.loop], withoutElements);
      return plan.arrays.writes.size > 0 ? copies.guarded(plan, general) : copies.startingOver(plan, general);
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs, withElements);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, valueCount: copies.valueCount, slots: copies.slots, blocks };
}

type PlanOf = (loop: IrLoop) => NumberLoop | undefined;
const gainOf = (plan: NumberLoop | undefined): number =>
  plan ? plan.slots.size + plan.values.size + (plan.arrays?.sources.size ?? 0) : 0;

function loopsIn(root: IrInstr): readonly IrLoop[] {
  const loops: IrLoop[] = [];
  forEachInstrDeep(root, (instr) => instr !== root && isIrLoop(instr) && loops.push(instr));
  return loops;
}

/** Whether a loop of `fn` may read a dynamic variable, or read or write a property. */
function holdsDynamicLoop(fn: IrFunction): boolean {
  let [loops, accesses] = [false, false];
  forEachInstr(fn, (instr) => {
    loops ||= isIrLoop(instr);
    accesses ||=
      instr.kind === "dyn.member_set" ||
      ((instr.kind === "slot.read" || instr.kind === "dyn.member_get") && instr.resultType?.kind === "dynamic");
  });
  return loops && accesses;
}

/** Where the parts of a function's copies get their values, slots, labels and allocation sites. */
class LoopCopies {
  valueCount: number;
  readonly slots: IrSlotDef[];
  readonly labels: LabelRanges;

  constructor(
    private readonly fn: IrFunction,
    private readonly facts: NumberLoopFacts,
    private readonly allocations: AllocSiteRegistry,
  ) {
    this.valueCount = fn.valueCount;
    this.slots = [...(fn.slots ?? [])];
    this.labels = new LabelRanges(fn);
  }

  /** `plan`'s loop, on Numbers where its test holds, else `general`. */
  guarded(plan: NumberLoop, general: () => readonly IrInstr[]): readonly IrInstr[] {
    const tests = new NumberLoopTests(this, plan);
    const own = this.ownVariables(plan);
    const copy = new NumberCopy(this, plan, tests.arrays(), own).instrs();
    const onNumbers = [...own.taken(), ...copy, ...own.handedBack()];
    if (tests.isEmpty) {
      forEachInstrDeep(plan.loop, ({ alloc }) => alloc !== undefined && this.allocations.retire(alloc));
      return onNumbers;
    }
    const all = tests.all();
    return [...tests.instrs, statementIf(all, onNumbers, [...general()])];
  }

  /** `plan`'s loop on the elements of its arrays as Numbers, and where that is left on the way, `general` from the start. */
  startingOver(plan: NumberLoop, general: () => readonly IrInstr[]): IrInstr[] {
    const done = this.newSlot("loop#done", { kind: "i32" });
    const [no, yes, isDone] = [this.fresh(), this.fresh(), this.fresh()];
    const tests = new NumberLoopTests(this, plan);
    const held = tests.arrays();
    const all = tests.all();
    const own = this.ownVariables(plan);
    const attempt = new NumberCopy(this, plan, held, own).leavable([i32Const(1, yes), writeSlot(done, yes)]);
    return [
      i32Const(0, no),
      writeSlot(done, no),
      ...tests.instrs,
      ...own.taken(),
      statementIf(all, [attempt]),
      readSlot(done, isDone, I32),
      statementIf(isDone, own.handedBack(), general()),
    ];
  }

  /**
   * Variables for what the copy of `plan` writes beside its Numbers. The ones of the function keep what they hold for
   * the loop that starts over, and what that loop does to them says nothing about the copy. One that nothing reads behind
   * the loop, such as the counter of a loop in it, is not handed back: that would be one more use of it as an f64.
   */
  private ownVariables({ loop, slots }: NumberLoop): OwnSlots {
    const written = new Map<number, IrType>();
    forEachInstrDeep(loop, (instr) => {
      if (instr.kind === "slot.write" && !slots.has(instr.slotIndex))
        written.set(instr.slotIndex, this.facts.types.get(instr.value)!);
    });
    const inside = instructionsOf(loop);
    const own = new OwnSlots(this.slots, "copy", () => this.fresh(), loop);
    for (const [slot, type] of written) own.add(slot, type, outlives(slot, loop, inside, this.fn, this.facts.ssa));
    return own;
  }

  contractsOf({ arrays }: NumberLoop): ArrayContracts {
    if (arrays?.writes.size) return TYPED;
    return this.facts.holdsTypedArrays ? DENSE_OR_TYPED : DENSE;
  }

  fresh(): IrValueId {
    return this.valueCount++ as IrValueId;
  }

  /** A slot for the Number that `slot` holds. */
  numberSlot(slot: number): number {
    return this.newSlot(`${this.slots[slot]!.name}#number`, { kind: "f64" });
  }

  private newSlot(name: string, type: IrSlotDef["type"]): number {
    const index = this.slots.length;
    this.slots.push({ index, name, type });
    return index;
  }

  box(value: IrValueId, result: IrValueId): IrInstr {
    return boxedNumber(value, result, this.allocations);
  }

  /** A copy that allocates is another allocation site than the instruction it was copied from. */
  withOwnAllocation(instr: IrInstr): IrInstr {
    const site = instr.alloc === undefined ? null : this.allocations.resolve(instr.alloc);
    return site ? { ...instr, alloc: this.allocations.fresh(site.kind, site.type, site.origin) } : instr;
  }
}

/** What the realm tells of the arrays a loop holds. A length is -1 for any other value, an element it lacks NaN. */
interface ArrayContracts {
  readonly length: OrdinaryObjectRuntimeFeature;
  /** What `read` and `write` take for the array. */
  readonly elements: OrdinaryObjectRuntimeFeature;
  readonly read: OrdinaryObjectRuntimeFeature;
  /** For a loop that writes, whose copy cannot be left. */
  readonly write?: OrdinaryObjectRuntimeFeature;
}
const DENSE: ArrayContracts = {
  length: "js.object.dense-length",
  elements: "js.object.dense-elements",
  read: "js.object.dense-number",
};
const DENSE_OR_TYPED: ArrayContracts = {
  length: "js.object.steady-length",
  elements: "js.object.steady-elements",
  read: "js.object.steady-number",
};
const TYPED: ArrayContracts = {
  length: "js.object.typed-array-held-length",
  elements: "js.object.typed-array-held-elements",
  read: "js.object.typed-array-held-read",
  write: "js.object.typed-array-held-write",
};

/** The tests in front of a loop on Numbers. */
class NumberLoopTests extends EntryTests {
  /** Tests that whatever `plan` takes for a Number is one. */
  constructor(
    private readonly copies: LoopCopies,
    private readonly plan: NumberLoop,
  ) {
    super(() => copies.fresh());
    for (const [value, incoming] of plan.values) if (incoming === "unknown") this.number(value);
    for (const [slot, incoming] of plan.slots) {
      if (incoming !== "unknown") continue;
      const value = this.fresh();
      this.instrs.push(readSlot(slot, value, irDynamic()));
      this.number(value);
    }
  }

  /** Tests that the loop can hold each of its arrays. */
  arrays(): ReadonlyMap<IrValueId, HeldArray> {
    return new Map([...(this.plan.arrays?.sources ?? [])].map(([array, source]) => [array, this.array(source)]));
  }

  private array(source: SteadySource): HeldArray {
    const [value, length, none] = [typeof source === "number" ? source : this.fresh(), this.fresh(), this.fresh()];
    if (typeof source !== "number") this.instrs.push({ ...source, result: value });
    this.instrs.push(realmCall(this.copies.contractsOf(this.plan).length, [value], length), i32Const(0, none));
    this.instrs.push(booleanOf("i32.ge_s", length, none, this.answer()));
    return { value, length };
  }
}

/** An array of a loop that passed the test in front of it, and its i32 length. */
interface HeldArray {
  readonly value: IrValueId;
  readonly length: IrValueId;
}

/** One copy of a loop on Numbers. */
class NumberCopy extends LoopCopy {
  /** The f64 of each value that is a Number. Where it has a name in `values` too, that is its box. */
  private readonly numbers = new Map<IrValueId, IrValueId>();
  private readonly slotOf = new Map<number, number>();
  /** The f64 length of each array, and its elements. */
  private readonly lengths = new Map<IrValueId, IrValueId>();
  private readonly elements = new Map<IrValueId, IrValueId>();
  private readonly contracts: ArrayContracts;

  constructor(
    private readonly copies: LoopCopies,
    private readonly plan: NumberLoop,
    private readonly held: ReadonlyMap<IrValueId, HeldArray>,
    /** What the copy calls the variables that are no Numbers and that it writes. */
    private readonly variables: OwnSlots,
  ) {
    super(copies.labels.next(), () => copies.fresh());
    this.contracts = copies.contractsOf(plan);
  }

  /** The copy, with the code that opens the boxes in front of it and fills them behind it. */
  instrs(): IrInstr[] {
    const { loop, slots, values } = this.plan;
    const before: IrInstr[] = [];
    const after: IrInstr[] = [];
    const unboxed = (value: IrValueId): IrValueId => {
      const result = this.fresh();
      before.push(unboxedNumber(value, result));
      return result;
    };
    for (const value of values.keys()) this.numbers.set(value, unboxed(value));
    for (const [array, { value, length }] of this.held) {
      const elements = this.fresh();
      before.push(realmCall(this.contracts.elements, [value], elements));
      this.elements.set(array, elements);
      const size = this.fresh();
      before.push({ kind: "unary", op: "f64.convert_i32_s", rand: length, result: size, resultType: F64 });
      this.lengths.set(array, size);
    }
    for (const [slot, incoming] of slots) {
      const own = this.copies.numberSlot(slot);
      this.slotOf.set(slot, own);
      if (incoming === "unread") continue;
      const [held, last, box] = [this.fresh(), this.fresh(), this.fresh()];
      before.push(readSlot(slot, held, irDynamic()));
      before.push(writeSlot(own, unboxed(held)));
      after.push(readSlot(own, last), this.copies.box(last, box), writeSlot(slot, box));
    }
    return [...before, ...this.copied(loop), ...after];
  }

  /** {@link instrs} in a block that an element of another kind leaves. */
  leavable(done: readonly IrInstr[]): IrInstr {
    return labeledBlock(this.labels.exit, [...this.instrs(), ...done]);
  }

  /** The i32 `place` of the Number `index`, and whether it is one: no array has an element at any other. */
  private placeOf(index: IrValueId) {
    const [place, back, isPlace] = [this.fresh(), this.fresh(), this.fresh()];
    const at = this.numbers.get(index)!;
    const instrs: IrInstr[] = [
      { kind: "unary", op: "i32.trunc_sat_f64_s", rand: at, result: place, resultType: I32 },
      { kind: "unary", op: "f64.convert_i32_s", rand: place, result: back, resultType: F64 },
      booleanOf("f64.eq", back, at, isPlace),
    ];
    return { instrs, place, isPlace };
  }

  /** {@link placeOf} as one i32, which is -1 where the array has no element. */
  private placeOrNone(index: IrValueId) {
    const { instrs, place: whenTrue, isPlace: condition } = this.placeOf(index);
    const [whenFalse, place] = [this.fresh(), this.fresh()];
    instrs.push(i32Const(-1, whenFalse));
    instrs.push({ kind: "select", condition, whenTrue, whenFalse, result: place, resultType: I32 });
    return { instrs, place };
  }

  private element(instr: IrInstr, array: IrValueId, index: IrValueId): IrInstr[] {
    const number = this.fresh();
    const read = (place: IrValueId): IrInstr => ({
      ...realmCall(this.contracts.read, [this.elements.get(array)!, place], number),
      site: instr.site,
    });
    if (this.contracts.write) {
      const { instrs, place } = this.placeOrNone(index);
      return [...instrs, read(place), ...this.named(instr, number)];
    }
    // Whatever is no Number in the array itself leaves the copy, and so does a NaN.
    const { instrs, place, isPlace } = this.placeOf(index);
    const [isNumber, isKnown] = [this.fresh(), this.fresh()];
    return [
      ...instrs,
      read(place),
      booleanOf("f64.eq", number, number, isNumber),
      booleanOf("i32.and", isPlace, isNumber, isKnown),
      statementIf(isKnown, [], [leave(this.labels.exit)]),
      ...this.named(instr, number),
    ];
  }

  private write({ array, index, value }: ArrayWrite, { site }: IrInstr): IrInstr[] {
    const { instrs, place } = this.placeOrNone(index);
    const operands = [this.elements.get(array)!, place, this.numbers.get(value)!];
    return [...instrs, { ...realmCall(this.contracts.write!, operands), site }];
  }

  protected copied(instr: IrInstr): IrInstr[] {
    return this.onNumbers(instr) ?? [this.renamed(instr)];
  }

  /** `instr` where it takes or answers a Number without its box. */
  private onNumbers(instr: IrInstr): IrInstr[] | undefined {
    const { site } = instr;
    switch (instr.kind) {
      case "slot.write": {
        const slot = this.slotOf.get(instr.slotIndex);
        return slot === undefined ? undefined : [writeSlot(slot, this.numbers.get(instr.value)!)];
      }
      case "slot.read": {
        const slot = this.slotOf.get(instr.slotIndex);
        return slot === undefined ? undefined : this.answers(instr, (result) => readSlot(slot, result));
      }
      case "box":
        return this.plan.isNumber(instr.result!) ? this.named(instr, this.valueOf(instr.value)) : undefined;
      case "if":
        return this.plan.isNumber(instr.result!)
          ? this.answers(instr, (result) => this.numberIf(instr, result))
          : undefined;
      case "dyn.member_get": {
        const read = this.plan.arrays?.reads.get(instr.result!);
        if (!read) return undefined;
        const { array, index } = read;
        return index === undefined ? this.named(instr, this.lengths.get(array)!) : this.element(instr, array, index);
      }
      case "dyn.member_set": {
        const write = this.plan.arrays?.writes.get(instr);
        return write && this.write(write, instr);
      }
      case "unbox":
      case "dyn.to_number": {
        const number = this.numbers.get(convertedToNumber(instr)!);
        if (number === undefined) return undefined;
        this.values.set(instr.result!, number);
        return [];
      }
      case "dyn.truthy": {
        const number = this.numbers.get(instr.value);
        if (number === undefined) return undefined;
        const [size, zero] = [this.fresh(), this.fresh()];
        return [
          { kind: "unary", op: "f64.abs", rand: number, result: size, resultType: F64, site },
          numberConst(0, zero),
          // False for a NaN.
          { ...booleanOf("f64.lt", zero, size, this.define(instr)), resultType: instr.resultType, site },
        ];
      }
      default: {
        const operation = dynamicOperationOf(instr);
        const [lhs, rhs] = operation?.operands.map((operand) => this.numbers.get(operand)) ?? [];
        if (!operation || lhs === undefined || rhs === undefined) return undefined;
        const calculation = { kind: "binary", op: operation.number, lhs, rhs, site } as const;
        return this.plan.isNumber(instr.result!)
          ? this.answers(instr, (result) => ({ ...calculation, result, resultType: F64 }))
          : [{ ...calculation, result: this.define(instr), resultType: instr.resultType }];
      }
    }
  }

  private numberIf(instr: IrInstrIf, result: IrValueId): IrInstr {
    const { then, else: otherwise } = this.withCopiedParts(instr);
    const [thenValue, elseValue] = [this.numbers.get(instr.thenValue)!, this.numbers.get(instr.elseValue)!];
    const cond = this.valueOf(instr.cond);
    return { ...instr, cond, then, thenValue, else: otherwise, elseValue, result, resultType: F64 };
  }

  protected override renamed(instr: IrInstr): IrInstr {
    const own = this.copies.withOwnAllocation(super.renamed(instr));
    if (own.kind !== "slot.read" && own.kind !== "slot.write") return own;
    return { ...own, slotIndex: this.variables.of(own.slotIndex) };
  }

  /** The instruction that `make` builds answers the Number that `instr` does. */
  private answers(instr: IrInstr, make: (result: IrValueId) => IrInstr): IrInstr[] {
    const result = this.fresh();
    return [make(result), ...this.named(instr, result)];
  }

  /** `number` is the Number that `instr` answers. It gets a box where the loop needs one too. */
  private named(instr: IrInstr, number: IrValueId): IrInstr[] {
    this.numbers.set(instr.result!, number);
    if (!this.plan.boxed.has(instr.result!)) return [];
    return [{ ...this.copies.box(number, this.define(instr)), site: instr.site }];
  }
}
