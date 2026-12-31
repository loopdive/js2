// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9050, #9074, #9680) The copy of a loop that calculates on Numbers as f64, and on the elements of the arrays that it
 * holds. `guarded-number-loops.ts` puts it behind its test.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { convertedToNumber, dynamicOperationOf } from "../analysis/dynamic-operations.js";
import { LabelRanges, LoopCopy, type OwnSlots } from "../analysis/loop-copies.js";
import { writesElements, type NumberLoop, type NumberLoopFacts } from "../analysis/number-loops.js";
import type { ArrayWrite } from "../analysis/steady-array-reads.js";
import type { IrFunction, IrInstr, IrInstrIf, IrSlotDef, IrValueId } from "../core/nodes.js";
import { labeledBlock, leave, readSlot, statementIf, writeSlot } from "../core/statements.js";
import { irDynamic } from "../core/types.js";
import type { OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { i32Const } from "./dynamic-value-chains.js";
import { booleanOf, F64, I32, numberConst } from "./dynamic-value-types.js";
import { boxedNumber, unboxedNumber } from "./entry-tests.js";

/** What the realm tells of the arrays a loop holds. A length is -1 for any other value, an element it lacks NaN. */
interface ArrayContracts {
  readonly length: OrdinaryObjectRuntimeFeature;
  /** What `read` and `write` take for the array. */
  readonly elements: OrdinaryObjectRuntimeFeature;
  readonly read: OrdinaryObjectRuntimeFeature;
  /** For a loop that {@link writesElements}. */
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

/** Where the parts of a function's copies get their values, slots, labels and allocation sites. */
export class CopyContext {
  valueCount: number;
  readonly slots: IrSlotDef[];
  readonly labels: LabelRanges;

  constructor(
    protected readonly fn: IrFunction,
    protected readonly facts: NumberLoopFacts,
    protected readonly allocations: AllocSiteRegistry,
  ) {
    this.valueCount = fn.valueCount;
    this.slots = [...(fn.slots ?? [])];
    this.labels = new LabelRanges(fn);
  }

  contractsOf(plan: NumberLoop): ArrayContracts {
    if (writesElements(plan)) return TYPED;
    return this.facts.holdsTypedArrays ? DENSE_OR_TYPED : DENSE;
  }

  fresh(): IrValueId {
    return this.valueCount++ as IrValueId;
  }

  /** A slot for the Number that `slot` holds. */
  numberSlot(slot: number): number {
    return this.newSlot(`${this.slots[slot]!.name}#number`, { kind: "f64" });
  }

  protected newSlot(name: string, type: IrSlotDef["type"]): number {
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

/** An array of a loop that passed the test in front of it, and its i32 length. */
export interface HeldArray {
  readonly value: IrValueId;
  readonly length: IrValueId;
}

/** One copy of a loop on Numbers. */
export class NumberCopy extends LoopCopy {
  /** The f64 of each value that is a Number. Where it has a name in `values` too, that is its box. */
  private readonly numbers = new Map<IrValueId, IrValueId>();
  private readonly slotOf = new Map<number, number>();
  /** The f64 length of each array, and its elements. */
  private readonly lengths = new Map<IrValueId, IrValueId>();
  private readonly elements = new Map<IrValueId, IrValueId>();
  private readonly contracts: ArrayContracts;

  constructor(
    private readonly copies: CopyContext,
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

  private read(array: IrValueId, place: IrValueId, number: IrValueId, { site }: IrInstr): IrInstr {
    return { ...realmCall(this.contracts.read, [this.elements.get(array)!, place], number), site };
  }

  /** The element of an array that holds Numbers alone. */
  private element(instr: IrInstr, array: IrValueId, index: IrValueId): IrInstr[] {
    const number = this.fresh();
    const { instrs, place } = this.placeOrNone(index);
    return [...instrs, this.read(array, place, number, instr), ...this.named(instr, number)];
  }

  /** The element of an array that may hold more: whatever is no Number in it leaves the copy, and so does a NaN. */
  private elementOrLeave(instr: IrInstr, array: IrValueId, index: IrValueId): IrInstr[] {
    const { instrs, place, isPlace } = this.placeOf(index);
    const [number, isNumber, isKnown] = [this.fresh(), this.fresh(), this.fresh()];
    return [
      ...instrs,
      this.read(array, place, number, instr),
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
        if (index === undefined) return this.named(instr, this.lengths.get(array)!);
        return writesElements(this.plan) ? this.element(instr, array, index) : this.elementOrLeave(instr, array, index);
      }
      case "dyn.member_set": {
        const write = this.plan.arrays?.writes.get(instr);
        return write && this.write(write, instr);
      }
      case "unbox":
      case "dyn.to_number": {
        const value = convertedToNumber(instr);
        const number = value === undefined ? undefined : this.numbers.get(value);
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
        if (this.plan.calls.has(instr)) return this.answeredCall(instr);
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

  /** The call of a function that answers a Number in its box, and what is in it. */
  private answeredCall(instr: IrInstr): IrInstr[] {
    const [call, number] = [this.renamed(instr), this.fresh()];
    this.numbers.set(instr.result!, number);
    return [call, unboxedNumber(call.result!, number)];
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
