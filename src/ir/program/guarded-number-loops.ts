// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9050, ADR-0023 decision B) A loop in two copies behind one test of the values that come in:
 *
 *     if (x and y hold Numbers) { copy of the loop, x and y as f64; x, y = their boxes } else { the loop as it was }
 *
 * `analysis/number-loops.ts` proves that the first copy never meets anything but Numbers in them. The test runs once,
 * before anything of the loop does, so a value of another kind takes the general copy from the start. A loop that is
 * known to begin with Numbers has the first copy alone.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { dynamicOperationOf, numberLoopOf, type NumberLoop, type NumberLoopFacts } from "../analysis/number-loops.js";
import { slotSsaOf, type IrLoop } from "../analysis/slot-ssa.js";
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
import { irDynamic } from "../core/types.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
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
  const plans = new Map<IrInstr, NumberLoop | undefined>();
  const planOf = (loop: IrLoop): NumberLoop | undefined => {
    if (!plans.has(loop)) plans.set(loop, sizeOf(loop) > MAX_COPIED ? undefined : numberLoopOf(loop, facts));
    return plans.get(loop);
  };
  const copies = new LoopCopies(fn, allocations);
  let budget = MAX_COPIED;

  /** The loops of `buffer`, the outer one first, unless a loop in it has more to gain. */
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      // A handler would read the variables that the copy keeps to itself.
      if (instr.kind === "try") return instr;
      const plan = isLoop(instr) ? planOf(instr) : undefined;
      const size = plan ? sizeOf(instr) : 0;
      if (!plan || size > budget || loopsIn(instr).some((inner) => gainOf(planOf(inner)) > gainOf(plan)))
        return mapNestedBuffers(instr, rewrite);
      budget -= size;
      return copies.guarded(plan);
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, valueCount: copies.valueCount, slots: copies.slots, blocks };
}

const isLoop = (instr: IrInstr): instr is IrLoop => instr.kind === "for.loop" || instr.kind === "while.loop";
const gainOf = (plan: NumberLoop | undefined): number => (plan ? plan.slots.size + plan.values.size : 0);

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

/** Whether a loop of `fn` may read a dynamic variable. */
function holdsDynamicLoop(fn: IrFunction): boolean {
  let [loops, reads] = [false, false];
  forEachInstr(fn, (instr) => {
    loops ||= isLoop(instr);
    reads ||= instr.kind === "slot.read" && instr.resultType?.kind === "dynamic";
  });
  return loops && reads;
}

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
    private readonly allocations: AllocSiteRegistry,
  ) {
    this.valueCount = fn.valueCount;
    this.slots = [...(fn.slots ?? [])];
    let labelRange = 0;
    forEachInstr(fn, (instr) => labelsOf(instr).forEach((label) => (labelRange = Math.max(labelRange, label + 1))));
    this.labelRange = labelRange;
  }

  /** `plan`'s loop, on Numbers where its test holds. */
  guarded(plan: NumberLoop): IrInstr[] {
    const tests: IrInstr[] = [];
    const answers: IrValueId[] = [];
    const test = (value: IrValueId): void => {
      const result = this.fresh();
      tests.push({ kind: "tag.test", value, tagId: NUMBER, result, resultType: I32 });
      answers.push(result);
    };
    for (const [value, incoming] of plan.values) if (incoming === "unknown") test(value);
    for (const [slot, incoming] of plan.slots) {
      if (incoming !== "unknown") continue;
      const held = this.fresh();
      tests.push(readSlot(slot, held, irDynamic()));
      test(held);
    }
    const onNumbers = new NumberCopy(this, plan).instrs();
    if (answers.length === 0) {
      forEachInstrDeep(plan.loop, ({ alloc }) => alloc !== undefined && this.allocations.retire(alloc));
      return onNumbers;
    }
    const all = answers.reduce((lhs, rhs) => {
      const result = this.fresh();
      tests.push(booleanOf("i32.and", lhs, rhs, result));
      return result;
    });
    return [...tests, statementIf(all, onNumbers, [plan.loop])];
  }

  fresh(): IrValueId {
    return this.valueCount++ as IrValueId;
  }

  /** A slot for the Number that `slot` holds. */
  numberSlot(slot: number): number {
    const index = this.slots.length;
    this.slots.push({ index, name: `${this.slots[slot]!.name}#number`, type: { kind: "f64" } });
    return index;
  }

  /** How far the labels of the next copy are from those of the function. */
  nextLabelOffset(): number {
    return ++this.copies * this.labelRange;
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

/** One copy of a loop on Numbers. */
class NumberCopy {
  /** The f64 of each value that is a Number. */
  private readonly numbers = new Map<IrValueId, IrValueId>();
  /** What every other value, or a Number in its box, is called in the copy. */
  private readonly values = new Map<IrValueId, IrValueId>();
  private readonly slotOf = new Map<number, number>();
  private readonly labelOffset: number;

  constructor(
    private readonly copies: LoopCopies,
    private readonly plan: NumberLoop,
  ) {
    this.labelOffset = copies.nextLabelOffset();
  }

  /** The copy, with the code that opens the boxes in front of it and fills them behind it. */
  instrs(): IrInstr[] {
    const { loop, slots, values } = this.plan;
    const before: IrInstr[] = [];
    const after: IrInstr[] = [];
    const unboxed = (value: IrValueId): IrValueId => {
      const result = this.copies.fresh();
      before.push({ kind: "unbox", value, tagId: NUMBER, result, resultType: F64 });
      return result;
    };
    for (const value of values.keys()) this.numbers.set(value, unboxed(value));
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
    const own = this.copies.withOwnAllocation(relabelled(this.withCopiedParts(instr), this.labelOffset));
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
