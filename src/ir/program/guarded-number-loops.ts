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
 * is left at the first element that is none, and the loop begins again as if that copy had never run:
 *
 *     if (a is dense) { copy, with `a[i]` as f64; done = 1 }  if (!done) { the variables as they were; the loop }
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { dynamicOperationOf, numberLoopOf, type NumberLoop, type NumberLoopFacts } from "../analysis/number-loops.js";
import { slotSsaOf, type IrLoop } from "../analysis/slot-ssa.js";
import type { SteadyArrays, SteadySource } from "../analysis/steady-array-reads.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { forEachInstr, irValueTypes } from "../analysis/value-types.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import {
  asLabelId,
  flatMapArray,
  forEachInstrDeep,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrLabelId,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { irDynamic, type IrType } from "../core/types.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { i32Const } from "./dynamic-value-chains.js";
import { booleanOf, F64, I32, numberConst, statementIf } from "./dynamic-value-types.js";

/** Instructions of the loops that one function may have twice. */
const MAX_COPIED = 400;
const NUMBER = JS_TAG_IDS.NumberF64;

export function guardNumberLoops(fn: IrFunction, allocations: AllocSiteRegistry): IrFunction {
  const ssa = holdsDynamicLoop(fn) ? slotSsaOf(fn) : undefined;
  if (!ssa) return fn;
  const slotReads = new Map<number, number>();
  forEachInstr(fn, (instr) => {
    if (instr.kind === "slot.read") slotReads.set(instr.slotIndex, (slotReads.get(instr.slotIndex) ?? 0) + 1);
  });
  const facts: NumberLoopFacts = { defs: definitionsOf(fn), types: irValueTypes(fn), ssa, slotReads };
  const planner = (takesElements: boolean): PlanOf => {
    const plans = new Map<IrLoop, NumberLoop | undefined>();
    return (loop) => {
      if (!plans.has(loop))
        plans.set(loop, sizeOf(loop) > MAX_COPIED ? undefined : numberLoopOf(loop, facts, takesElements));
      return plans.get(loop);
    };
  };
  const [withElements, withoutElements] = [planner(true), planner(false)];
  const copies = new LoopCopies(fn, facts.types, allocations);
  let budget = MAX_COPIED;

  /** The loops of `buffer`, the outer one first, unless a loop in it has more to gain. */
  const rewrite = (buffer: readonly IrInstr[], planOf: PlanOf): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      // A handler would read the variables that the copy keeps to itself.
      if (instr.kind === "try") return instr;
      const plan = isLoop(instr) ? planOf(instr) : undefined;
      const size = plan ? sizeOf(instr) : 0;
      if (!plan || size > budget || loopsIn(instr).some((inner) => gainOf(planOf(inner)) > gainOf(plan)))
        return mapNestedBuffers(instr, (nested) => rewrite(nested, planOf));
      budget -= size;
      if (!plan.arrays) return copies.guarded(plan);
      // Where an element is no Number, the variables may still be.
      return copies.startingOver(plan, plan.arrays, () => rewrite([plan.loop], withoutElements));
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs, withElements);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, valueCount: copies.valueCount, slots: copies.slots, blocks };
}

const isLoop = (instr: IrInstr): instr is IrLoop => instr.kind === "for.loop" || instr.kind === "while.loop";
type PlanOf = (loop: IrLoop) => NumberLoop | undefined;
const gainOf = (plan: NumberLoop | undefined): number =>
  plan ? plan.slots.size + plan.values.size + (plan.arrays?.sources.size ?? 0) : 0;

function loopsIn(root: IrInstr): readonly IrLoop[] {
  const loops: IrLoop[] = [];
  forEachInstrDeep(root, (instr) => instr !== root && isLoop(instr) && loops.push(instr));
  return loops;
}

function sizeOf(root: IrInstr): number {
  let size = 0;
  forEachInstrDeep(root, () => size++);
  return size;
}

/** Whether a loop of `fn` may read a dynamic variable or a property. */
function holdsDynamicLoop(fn: IrFunction): boolean {
  let [loops, reads] = [false, false];
  forEachInstr(fn, (instr) => {
    loops ||= isLoop(instr);
    reads ||= (instr.kind === "slot.read" || instr.kind === "dyn.member_get") && instr.resultType?.kind === "dynamic";
  });
  return loops && reads;
}

const unboxedNumber = (value: IrValueId, result: IrValueId): IrInstr => ({
  kind: "unbox",
  value,
  tagId: NUMBER,
  result,
  resultType: F64,
});

const LABEL_FIELDS = ["loopLabel", "label", "breakLabel"] as const;
type Labelled = { readonly [field in (typeof LABEL_FIELDS)[number]]?: IrLabelId };
const labelsOf = (instr: IrInstr): readonly IrLabelId[] =>
  LABEL_FIELDS.flatMap((field) => (instr as Labelled)[field] ?? []);

/** `instr` with the labels it names or sets moved up by `offset`. */
function relabelled(instr: IrInstr, offset: number): IrInstr {
  const moved = LABEL_FIELDS.flatMap((field) => {
    const label = (instr as Labelled)[field];
    return label === undefined ? [] : [[field, asLabelId(label + offset)] as const];
  });
  return moved.length === 0 ? instr : { ...instr, ...Object.fromEntries(moved) };
}

/** Where the parts of a function's copies get their values, slots, labels and allocation sites. */
class LoopCopies {
  valueCount: number;
  readonly slots: IrSlotDef[];
  /** The labels of the function are below it, and those of the n-th copy between n and n + 1 times it. */
  private readonly labelRange: number;
  private copies = 0;

  constructor(
    fn: IrFunction,
    private readonly types: NumberLoopFacts["types"],
    private readonly allocations: AllocSiteRegistry,
  ) {
    this.valueCount = fn.valueCount;
    this.slots = [...(fn.slots ?? [])];
    let labelRange = 0;
    forEachInstr(fn, (instr) => labelsOf(instr).forEach((label) => (labelRange = Math.max(labelRange, label + 1))));
    // One more than the function has: a copy's own exit.
    this.labelRange = labelRange + 1;
  }

  /** `plan`'s loop, on Numbers where its test holds. */
  guarded(plan: NumberLoop): IrInstr[] {
    const tests = new EntryTests(this, plan);
    const onNumbers = new NumberCopy(this, plan).instrs();
    if (tests.isEmpty) {
      forEachInstrDeep(plan.loop, ({ alloc }) => alloc !== undefined && this.allocations.retire(alloc));
      return onNumbers;
    }
    const all = tests.all();
    return [...tests.instrs, statementIf(all, onNumbers, [plan.loop])];
  }

  /** `plan`'s loop on the elements of `arrays` as Numbers, and where that is left on the way, `general` from the start. */
  startingOver(plan: NumberLoop, arrays: SteadyArrays, general: () => readonly IrInstr[]): IrInstr[] {
    const done = this.newSlot("loop#done", { kind: "i32" });
    const [no, yes, isDone] = [this.fresh(), this.fresh(), this.fresh()];
    const tests = new EntryTests(this, plan);
    const held = new Map([...arrays.sources].map(([array, source]) => [array, tests.dense(source)]));
    const all = tests.all();
    const attempt = new NumberCopy(this, plan, held).leavable([i32Const(1, yes), writeSlot(done, yes)]);
    const { saves, restores } = this.savedSlots(plan);
    return [
      i32Const(0, no),
      writeSlot(done, no),
      ...tests.instrs,
      ...saves,
      statementIf(all, [attempt]),
      readSlot(done, isDone, I32),
      statementIf(isDone, [], [...restores, ...general()]),
    ];
  }

  /** What brings back the variables that the copy of `plan` writes in place, for the loop that starts over. */
  private savedSlots({ loop, slots }: NumberLoop) {
    const written = new Map<number, IrType>();
    forEachInstrDeep(loop, (instr) => {
      if (instr.kind === "slot.write" && !slots.has(instr.slotIndex))
        written.set(instr.slotIndex, this.types.get(instr.value)!);
    });
    const moved = (from: number, to: number, type: IrType): IrInstr[] => {
      const value = this.fresh();
      return [readSlot(from, value, type), writeSlot(to, value)];
    };
    const [saves, restores]: [IrInstr[], IrInstr[]] = [[], []];
    for (const [slot, type] of written) {
      const { name, type: slotType } = this.slots[slot]!;
      const saved = this.newSlot(`${name}#before`, slotType);
      saves.push(...moved(slot, saved, type));
      restores.push(...moved(saved, slot, type));
    }
    return { saves, restores };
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

  /** How far the labels of the next copy are from those of the function, and its label for the way out. */
  nextLabels(): { readonly offset: number; readonly exit: IrLabelId } {
    const offset = ++this.copies * this.labelRange;
    return { offset, exit: asLabelId(offset + this.labelRange - 1) };
  }

  box(value: IrValueId, result: IrValueId): IrInstr {
    const toType = irDynamic(NUMBER);
    return { kind: "box", value, toType, result, resultType: toType, alloc: this.allocations.fresh("box", toType) };
  }

  /** A copy that allocates is another allocation site than the instruction it was copied from. */
  withOwnAllocation(instr: IrInstr): IrInstr {
    const site = instr.alloc === undefined ? null : this.allocations.resolve(instr.alloc);
    return site ? { ...instr, alloc: this.allocations.fresh(site.kind, site.type, site.origin) } : instr;
  }
}

/** The tests in front of a loop. They read variables and kinds and change nothing. */
class EntryTests {
  readonly instrs: IrInstr[] = [];
  private readonly answers: IrValueId[] = [];

  /** Tests that whatever `plan` takes for a Number is one. */
  constructor(
    private readonly copies: LoopCopies,
    { values, slots }: NumberLoop,
  ) {
    for (const [value, incoming] of values) if (incoming === "unknown") this.number(value);
    for (const [slot, incoming] of slots) {
      if (incoming !== "unknown") continue;
      const value = copies.fresh();
      this.instrs.push(readSlot(slot, value, irDynamic()));
      this.number(value);
    }
  }

  get isEmpty(): boolean {
    return this.answers.length === 0;
  }

  private number(value: IrValueId): void {
    const result = this.answer();
    this.instrs.push({ kind: "tag.test", value, tagId: NUMBER, result, resultType: I32 });
  }

  /** Tests that `source` is a dense array. */
  dense(source: SteadySource): HeldArray {
    const [value, length, none] = [
      typeof source === "number" ? source : this.copies.fresh(),
      this.copies.fresh(),
      this.copies.fresh(),
    ];
    if (typeof source !== "number") this.instrs.push({ ...source, result: value });
    this.instrs.push(realmCall("js.object.dense-length", [value], length), i32Const(0, none));
    this.instrs.push({
      kind: "binary",
      op: "i32.ge_s",
      lhs: length,
      rhs: none,
      result: this.answer(),
      resultType: I32,
    });
    return { value, length };
  }

  /** Whether all of them hold, of which there is at least one. */
  all(): IrValueId {
    return this.answers.reduce((lhs, rhs) => {
      const result = this.copies.fresh();
      this.instrs.push(booleanOf("i32.and", lhs, rhs, result));
      return result;
    });
  }

  private answer(): IrValueId {
    const result = this.copies.fresh();
    this.answers.push(result);
    return result;
  }
}

/** An array of a loop that was found dense in front of it, and its i32 length. */
interface HeldArray {
  readonly value: IrValueId;
  readonly length: IrValueId;
}

/** One copy of a loop on Numbers. */
class NumberCopy {
  /** The f64 of each value that is a Number. */
  private readonly numbers = new Map<IrValueId, IrValueId>();
  /** What every other value, or a Number in its box, is called in the copy. */
  private readonly values = new Map<IrValueId, IrValueId>();
  private readonly slotOf = new Map<number, number>();
  /** The f64 length of each array, and its elements. */
  private readonly lengths = new Map<IrValueId, IrValueId>();
  private readonly elements = new Map<IrValueId, IrValueId>();
  private readonly labels: ReturnType<LoopCopies["nextLabels"]>;

  constructor(
    private readonly copies: LoopCopies,
    private readonly plan: NumberLoop,
    private readonly held: ReadonlyMap<IrValueId, HeldArray> = new Map(),
  ) {
    this.labels = copies.nextLabels();
  }

  /** The copy, with the code that opens the boxes in front of it and fills them behind it. */
  instrs(): IrInstr[] {
    const { loop, slots, values } = this.plan;
    const before: IrInstr[] = [];
    const after: IrInstr[] = [];
    const unboxed = (value: IrValueId): IrValueId => {
      const result = this.copies.fresh();
      before.push(unboxedNumber(value, result));
      return result;
    };
    for (const value of values.keys()) this.numbers.set(value, unboxed(value));
    for (const [array, { value, length }] of this.held) {
      const elements = this.copies.fresh();
      before.push(realmCall("js.object.dense-elements", [value], elements));
      this.elements.set(array, elements);
      const size = this.copies.fresh();
      before.push({ kind: "unary", op: "f64.convert_i32_s", rand: length, result: size, resultType: F64 });
      this.lengths.set(array, size);
    }
    for (const [slot, incoming] of slots) {
      const own = this.copies.numberSlot(slot);
      this.slotOf.set(slot, own);
      if (incoming === "unread") continue;
      const [held, last, box] = [this.copies.fresh(), this.copies.fresh(), this.copies.fresh()];
      before.push(readSlot(slot, held, irDynamic()));
      before.push(writeSlot(own, unboxed(held)));
      after.push(readSlot(own, last), this.copies.box(last, box), writeSlot(slot, box));
    }
    return [...before, ...this.copied(loop), ...after];
  }

  /** {@link instrs} in a block that an element of another kind leaves. */
  leavable(done: readonly IrInstr[]): IrInstr {
    const body = [...this.instrs(), ...done];
    return { kind: "labeled.block", label: this.labels.exit, body, result: null, resultType: null };
  }

  /** The element that `instr` reads. Whatever is no Number in the array itself leaves the copy, and so does a NaN. */
  private element(instr: IrInstr, array: IrValueId, index: IrValueId): IrInstr[] {
    const fresh = (): IrValueId => this.copies.fresh();
    const [place, back, isIndex, number, isNumber, isKnown] = [fresh(), fresh(), fresh(), fresh(), fresh(), fresh()];
    const at = this.numbers.get(index)!;
    const exit: IrInstr = {
      kind: "br.label",
      label: this.labels.exit,
      mode: "break",
      result: null,
      resultType: null,
    };
    return [
      { kind: "unary", op: "i32.trunc_sat_f64_s", rand: at, result: place, resultType: I32 },
      { kind: "unary", op: "f64.convert_i32_s", rand: place, result: back, resultType: F64 },
      booleanOf("f64.eq", back, at, isIndex),
      { ...realmCall("js.object.dense-number", [this.elements.get(array)!, place], number), site: instr.site },
      booleanOf("f64.eq", number, number, isNumber),
      booleanOf("i32.and", isIndex, isNumber, isKnown),
      statementIf(isKnown, [], [exit]),
      ...this.named(instr, number),
    ];
  }

  private copied(instr: IrInstr): IrInstr[] {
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
      case "dyn.to_number": {
        const number = this.numbers.get(instr.value);
        if (number === undefined) return undefined;
        this.values.set(instr.result!, number);
        return [];
      }
      case "dyn.truthy": {
        const number = this.numbers.get(instr.value);
        if (number === undefined) return undefined;
        const [size, zero] = [this.copies.fresh(), this.copies.fresh()];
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

  /** `instr` as it is, on the values of the copy. */
  private renamed(instr: IrInstr): IrInstr {
    const own = this.copies.withOwnAllocation(relabelled(this.withCopiedParts(instr), this.labels.offset));
    const renamed = mapDirectUses(own, (value) => this.valueOf(value));
    return instr.result === null ? renamed : { ...renamed, result: this.define(instr) };
  }

  private withCopiedParts<Instr extends IrInstr>(instr: Instr): Instr {
    return mapNestedBuffers(instr, (buffer) => buffer.flatMap((part) => this.copied(part))) as Instr;
  }

  private valueOf(value: IrValueId): IrValueId {
    return this.values.get(value) ?? value;
  }

  private define({ result }: IrInstr): IrValueId {
    const defined = this.copies.fresh();
    this.values.set(result!, defined);
    return defined;
  }

  /** The instruction that `make` builds answers the Number that `instr` does. */
  private answers(instr: IrInstr, make: (result: IrValueId) => IrInstr): IrInstr[] {
    const result = this.copies.fresh();
    return [make(result), ...this.named(instr, result)];
  }

  /** `number` is the Number that `instr` answers. It gets a box where the loop needs one too. */
  private named(instr: IrInstr, number: IrValueId): IrInstr[] {
    this.numbers.set(instr.result!, number);
    if (!this.plan.boxed.has(instr.result!)) return [];
    return [{ ...this.copies.box(number, this.define(instr)), site: instr.site }];
  }
}
