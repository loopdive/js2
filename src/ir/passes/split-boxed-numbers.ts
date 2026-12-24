// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Keeps the Numbers of a function that computes on untyped values out of their boxes.
 *
 * The homes `numberHomesOf` finds hold their value in parts ({@link Parts}). A test of its kind and the Number inside
 * it are then read from the parts, and the carrier is only put together where something else needs it. A home whose
 * last write is in view hands on the parts of that write, so what follows a box knows that it is a Number: the tests
 * answer at compile time, and an `if` on such an answer is only its arm.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { effectsOf, type IrEffects } from "../analysis/effects.js";
import { askedKind, isCarrier, numberHomesOf, type NumberHomes } from "../analysis/number-homes.js";
import { INTRINSIC_SIGNATURE_VERSION } from "../core/intrinsics.js";
import {
  asValueId,
  collectTerminatorUses,
  directUses,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { renameDirectOperands, renameInstrOperands, renameTerminatorOperands } from "./inline-small.js";

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const CARRIER = irVal({ kind: "externref" });

/** A dynamic value in parts. */
interface Parts {
  /** Whether it is a Number: `true`, or an i32 that says so. */
  readonly isNumber: true | IrValueId;
  /** The Number, and any f64 where it is none. */
  readonly number: IrValueId;
  /** The carrier where it is no Number, and any other where it is one. */
  readonly other?: IrValueId;
  /** The carrier in either case, where the function has it. */
  readonly whole?: IrValueId;
}

/** The slots that hold the first two parts; the third stays in the slot of the variable. */
interface Home {
  readonly isNumber: number;
  readonly number: number;
  readonly other: number;
}

type Known = Map<number, Parts>;

const endsInJump = (arm: readonly IrInstr[]) => ["br.label", "early.return", "throw"].includes(arm.at(-1)?.kind ?? "");

class NumberSplitter {
  readonly slots: IrSlotDef[];
  readonly rename = new Map<IrValueId, IrValueId>();
  valueCount: number;
  private out: IrInstr[] = [];
  private readonly parts = new Map<IrValueId, Parts>();
  private readonly homes = new Map<number, Home>();
  private readonly truths = new Map<IrValueId, boolean>();
  /** The values that a true condition proves to be Numbers. */
  private readonly proves = new Map<IrValueId, readonly Parts[]>();
  /** The value that is no Number where the condition fails: a condition on more than one says nothing about each. */
  private readonly refutes = new Map<IrValueId, Parts>();
  /** What the arm the walk is in knows: whether a value is a Number, and the carriers put together so far. */
  private proven = new Map<Parts, boolean>();
  private boxed = new Map<Parts, IrValueId>();
  private readonly effects = new Map<IrInstr, IrEffects>();

  constructor(
    fn: IrFunction,
    private readonly split: NumberHomes,
    private readonly registry: AllocSiteRegistry | undefined,
  ) {
    this.slots = [...(fn.slots ?? [])];
    this.valueCount = fn.valueCount;
    for (const slot of split.slots) this.homes.set(slot, this.newHome(this.slots[slot]!.name, slot));
  }

  /** The instructions `build` emits, in a scope of their own: what it learns ends with them. */
  scope(build: () => void): IrInstr[] {
    const outer = { out: this.out, proven: this.proven, boxed: this.boxed };
    this.out = [];
    this.proven = new Map(outer.proven);
    this.boxed = new Map(outer.boxed);
    build();
    const result = this.out;
    Object.assign(this, outer);
    return result;
  }

  visitAll(buffer: readonly IrInstr[], known: Known): void {
    for (const instr of buffer) this.visit(instr, known);
  }

  /** The carrier `value` stands for, for a use of the carrier itself. */
  carrier(value: IrValueId): IrValueId {
    const parts = this.parts.get(value);
    if (!parts) return value;
    const known = parts.whole ?? this.boxed.get(parts);
    if (known !== undefined) return known;
    const isNumber = parts.isNumber === true || this.proven.get(parts);
    if (isNumber === false) return parts.other!;
    const whole = isNumber ? this.box(parts.number) : this.boxOrOther(parts);
    this.boxed.set(parts, whole);
    return whole;
  }

  private boxOrOther({ isNumber, number, other }: Parts): IrValueId {
    let thenValue!: IrValueId;
    const then = this.scope(() => (thenValue = this.box(number)));
    const cond = isNumber as IrValueId;
    return this.emit({ kind: "if", cond, then, thenValue, else: [], elseValue: other! } as const, CARRIER);
  }

  private visit(instr: IrInstr, known: Known): void {
    const asked = askedKind(instr);
    const parts = asked && this.parts.get(asked.value);
    if (parts) this.answer(instr, parts, asked.number);
    else if (instr.kind === "slot.write") this.store(instr, known);
    else if (instr.kind === "slot.read") this.load(instr, known);
    else if (instr.kind === "if" || instr.kind === "if.stmt") this.branch(instr, known);
    else if (!this.takesParts(instr)) this.keep(instr, known);
  }

  /** Whether the parts of its operands answer `instr`. Learns what the result of another one is. */
  private takesParts(instr: IrInstr): boolean {
    if (instr.kind === "const" && instr.value.kind === "bool") this.truths.set(instr.result!, instr.value.value);
    else if (instr.kind === "binary") this.combine(instr);
    else if (instr.kind === "coerce.to_externref" && isCarrier(instr.resultType)) {
      const parts = this.parts.get(instr.value);
      if (parts) this.parts.set(instr.result!, parts);
      return parts !== undefined;
    } else if (instr.kind === "intrinsic" && !instr.provider) {
      const operand = instr.args[0]!;
      if (instr.id === "js.number.box") {
        const sinks = this.split.boxes.has(instr.result!);
        this.parts.set(instr.result!, { isNumber: true, number: operand, whole: sinks ? undefined : instr.result! });
        return sinks;
      }
      const parts = instr.id === "js.number.unbox" ? this.parts.get(operand) : undefined;
      if (parts && (parts.isNumber === true || this.proven.get(parts))) {
        this.rename.set(instr.result!, parts.number);
        return true;
      }
    }
    return false;
  }

  private keep(instr: IrInstr, known: Known): void {
    const written = effectsOf(instr, this.effects).writeSlots;
    for (const slot of written) known.delete(slot);
    const next = this.withCarriers(
      mapNestedBuffers(instr, (buffer) => this.scope(() => this.visitAll(buffer, new Map(known)))),
    );
    this.out.push(next);
  }

  /** `instr` with its operands that are in parts put together. */
  private withCarriers<T extends IrInstr>(instr: T): T {
    const carriers = new Map<IrValueId, IrValueId>();
    for (const value of directUses(instr)) {
      const carrier = this.carrier(value);
      if (carrier !== value) carriers.set(value, carrier);
    }
    return renameDirectOperands(instr, carriers) as T;
  }

  /** The answer to a question about the kind of a value in parts. */
  private answer(instr: IrInstr, parts: Parts, number: boolean): void {
    const isNumber = parts.isNumber === true || this.proven.get(parts);
    if (number) {
      this.proves.set(instr.result!, [parts]);
      this.refutes.set(instr.result!, parts);
    }
    if (isNumber === true || (isNumber === false && number)) {
      this.decide(instr, isNumber === number);
      return;
    }
    if (number) {
      this.rename.set(instr.result!, parts.isNumber as IrValueId);
      return;
    }
    const question = renameDirectOperands(instr, new Map(directUses(instr).map((use) => [use, parts.other!])));
    if (isNumber === false || parts.whole !== undefined) {
      this.out.push(question);
      return;
    }
    // The other part of a Number is any carrier, so its answer only counts where there is no Number.
    const lhs = this.emit({ kind: "unary", op: "i32.eqz", rand: parts.isNumber as IrValueId } as const, I32);
    const rhs = this.emit(question, instr.resultType!);
    const { result, resultType, site } = instr;
    this.out.push({ kind: "binary", op: "i32.and", lhs, rhs, result, resultType, site });
  }

  private combine(instr: Extract<IrInstr, { kind: "binary" }>): void {
    if (instr.op !== "i32.and" && instr.op !== "i32.or") return;
    const [left, right] = [this.truths.get(instr.lhs), this.truths.get(instr.rhs)];
    const decisive = instr.op === "i32.or";
    if (left === decisive || right === decisive) this.truths.set(instr.result!, decisive);
    else if (left !== undefined && right !== undefined) this.truths.set(instr.result!, !decisive);
    if (instr.op === "i32.and")
      this.proves.set(instr.result!, [...(this.proves.get(instr.lhs) ?? []), ...(this.proves.get(instr.rhs) ?? [])]);
  }

  private store(instr: Extract<IrInstr, { kind: "slot.write" }>, known: Known): void {
    const { slotIndex, value } = instr;
    const home = this.homes.get(slotIndex);
    const parts = home ? this.partsOf(value) : this.parts.get(value);
    if (home) this.write(home, parts!);
    else this.out.push(this.withCarriers(instr));
    if (parts && isCarrier({ kind: "val", val: this.slots[slotIndex]!.type })) known.set(slotIndex, parts);
    else known.delete(slotIndex);
  }

  private load(instr: Extract<IrInstr, { kind: "slot.read" }>, known: Known): void {
    const home = this.homes.get(instr.slotIndex);
    if (home && !known.has(instr.slotIndex)) known.set(instr.slotIndex, this.read(home));
    const parts = known.get(instr.slotIndex);
    if (parts) this.parts.set(instr.result!, parts);
    else this.out.push(instr);
  }

  private branch(instr: Extract<IrInstr, { kind: "if" | "if.stmt" }>, known: Known): void {
    const truth = this.truths.get(instr.cond);
    const taken = truth === undefined ? undefined : truth ? instr.then : instr.else;
    if (taken && !endsInJump(taken)) {
      this.takeArm(instr, taken, truth!, known);
      return;
    }
    const [proven, refuted] = [this.proves.get(instr.cond) ?? [], this.refutes.get(instr.cond)];
    const arm = (buffer: readonly IrInstr[], isThen: boolean, value?: () => void) =>
      this.scope(() => {
        if (isThen) for (const parts of proven) this.proven.set(parts, true);
        else if (refuted) this.proven.set(refuted, false);
        this.visitAll(buffer, new Map(known));
        value?.();
      });
    if (instr.kind === "if" && this.split.joins.has(instr)) this.splitJoin(instr, arm);
    else if (instr.kind === "if") {
      let { thenValue, elseValue } = instr;
      const then = arm(instr.then, true, () => (thenValue = this.carrier(thenValue)));
      const otherwise = arm(instr.else, false, () => (elseValue = this.carrier(elseValue)));
      this.out.push({ ...instr, then, thenValue, else: otherwise, elseValue });
    } else this.out.push({ ...instr, then: arm(instr.then, true), else: arm(instr.else, false) });
    for (const slot of effectsOf(instr, this.effects).writeSlots) known.delete(slot);
  }

  private takeArm(
    instr: Extract<IrInstr, { kind: "if" | "if.stmt" }>,
    taken: readonly IrInstr[],
    truth: boolean,
    known: Known,
  ): void {
    for (const dropped of truth ? instr.else : instr.then) retireAllocsIn(dropped, this.registry);
    this.visitAll(taken, known);
    if (instr.kind !== "if") return;
    const value = truth ? instr.thenValue : instr.elseValue;
    const parts = this.parts.get(value);
    if (parts) this.parts.set(instr.result!, parts);
    else this.rename.set(instr.result!, value);
  }

  private splitJoin(
    join: IrInstrIf,
    arm: (buffer: readonly IrInstr[], isThen: boolean, value: () => void) => IrInstr[],
  ): void {
    const home = this.newHome("joined");
    const store = (value: IrValueId) => () => this.write(home, this.partsOf(value));
    const then = arm(join.then, true, store(join.thenValue));
    const otherwise = arm(join.else, false, store(join.elseValue));
    const { cond, site } = join;
    this.out.push({ kind: "if.stmt", cond, then, else: otherwise, result: null, resultType: null, site });
    this.parts.set(join.result!, this.read(home));
  }

  /** The parts of any carrier. */
  private partsOf(value: IrValueId): Parts {
    const known = this.parts.get(value);
    if (known) return known;
    const isNumber = this.intrinsic("js.value.is_number", value, I32);
    let [thenValue, elseValue] = [value, value];
    const then = this.scope(() => (thenValue = this.intrinsic("js.number.unbox", value, F64)));
    const none = { kind: "const", value: { kind: "f64", value: 0 } } as const;
    const otherwise = this.scope(() => (elseValue = this.emit(none, F64)));
    const join = { kind: "if", cond: isNumber, then, thenValue, else: otherwise, elseValue } as const;
    return { isNumber, number: this.emit(join, F64), other: value, whole: value };
  }

  private write(home: Home, { isNumber, number, other, whole }: Parts): void {
    const flag =
      isNumber === true ? this.emit({ kind: "const", value: { kind: "i32", value: 1 } } as const, I32) : isNumber;
    const write = (slotIndex: number, value: IrValueId) =>
      this.out.push({ kind: "slot.write", slotIndex, value, result: null, resultType: null });
    write(home.isNumber, flag);
    write(home.number, number);
    if (isNumber !== true) write(home.other, (other ?? whole)!);
  }

  private read(home: Home): Parts {
    const read = (slotIndex: number, type: IrType) => this.emit({ kind: "slot.read", slotIndex } as const, type);
    return { isNumber: read(home.isNumber, I32), number: read(home.number, F64), other: read(home.other, CARRIER) };
  }

  private newHome(name: string, other?: number): Home {
    const slot = (suffix: string, kind: "i32" | "f64" | "externref"): number =>
      this.slots.push({ index: this.slots.length, name: name + suffix, type: { kind } }) - 1;
    return {
      isNumber: slot("$isNumber", "i32"),
      number: slot("$number", "f64"),
      other: other ?? slot("$other", "externref"),
    };
  }

  private decide(instr: IrInstr, value: boolean): void {
    this.truths.set(instr.result!, value);
    const { result, resultType, site } = instr;
    this.out.push({ kind: "const", value: { kind: "i32", value: value ? 1 : 0 }, result, resultType, site });
  }

  private box(number: IrValueId): IrValueId {
    return this.intrinsic("js.number.box", number, CARRIER);
  }

  private intrinsic(id: "js.number.box" | "js.number.unbox" | "js.value.is_number", value: IrValueId, type: IrType) {
    return this.emit({ kind: "intrinsic", id, version: INTRINSIC_SIGNATURE_VERSION, args: [value] } as const, type);
  }

  private emit(instr: object, resultType: IrType): IrValueId {
    const result = asValueId(this.valueCount++);
    this.out.push({ ...instr, result, resultType } as IrInstr);
    return result;
  }
}

/** `rename` with every chain of names followed to its end. */
function settled(rename: ReadonlyMap<IrValueId, IrValueId>): ReadonlyMap<IrValueId, IrValueId> {
  const last = (value: IrValueId): IrValueId => {
    const next = rename.get(value);
    return next === undefined ? value : last(next);
  };
  return new Map([...rename.keys()].map((value) => [value, last(value)]));
}

export function splitBoxedNumbers(fn: IrFunction, registry?: AllocSiteRegistry): IrFunction {
  const homes = numberHomesOf(fn);
  if (homes.slots.size === 0 && homes.joins.size === 0) return fn;
  const splitter = new NumberSplitter(fn, homes, registry);
  const [block] = fn.blocks;
  const carriers = new Map<IrValueId, IrValueId>();
  const instrs = splitter.scope(() => {
    splitter.visitAll(block!.instrs, new Map());
    for (const value of collectTerminatorUses(block!)) carriers.set(value, splitter.carrier(value));
  });
  const rename = settled(splitter.rename);
  return {
    ...fn,
    valueCount: splitter.valueCount,
    slots: splitter.slots,
    blocks: [
      {
        ...block!,
        instrs: instrs.map((instr) => renameInstrOperands(instr, rename)),
        terminator: renameTerminatorOperands(renameTerminatorOperands(block!.terminator, carriers), rename),
      },
    ],
  };
}
