// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Keeps the Numbers that a loop computes on untyped values out of their boxes.
 *
 * The homes `numberHomesOf` finds hold their value in parts ({@link Parts}). A test for a Number and the Number itself
 * are then read from the parts, and the carrier is only put together where something else needs it. The hygiene round
 * that follows drops the boxes nothing reads and the arms of the tests that are answered here.
 */
import { effectsOf, type IrEffects } from "../analysis/effects.js";
import { isCarrier, numberHomesOf, type NumberHomes } from "../analysis/number-homes.js";
import { INTRINSIC_SIGNATURE_VERSION } from "../core/intrinsics.js";
import {
  asValueId,
  collectTerminatorUses,
  directUses,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";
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
  readonly other: IrValueId;
  /** Whether `other` is the carrier of a Number too. */
  readonly whole: boolean;
}

/** The slots of the three parts; the variable's own slot holds the third. */
interface Home {
  readonly isNumber: number;
  readonly number: number;
  readonly other: number;
}

/** What the split slots hold where the walk is. */
type Known = Map<number, Parts>;

class NumberSplitter {
  readonly slots: IrSlotDef[];
  readonly rename = new Map<IrValueId, IrValueId>();
  valueCount: number;
  private out: IrInstr[] = [];
  private readonly parts = new Map<IrValueId, Parts>();
  private readonly homes = new Map<number, Home>();
  /** The values that a true condition proves to be Numbers. */
  private readonly proves = new Map<IrValueId, readonly Parts[]>();
  /** The value a condition is the test of: it is no Number where that fails. A condition on two says nothing of each. */
  private readonly tests = new Map<IrValueId, Parts>();
  /** Whether a value is a Number, where the arm the walk is in tells. */
  private proven: ReadonlyMap<Parts, boolean> = new Map();
  private readonly effects = new Map<IrInstr, IrEffects>();

  constructor(
    fn: IrFunction,
    private readonly split: NumberHomes,
  ) {
    this.slots = [...(fn.slots ?? [])];
    this.valueCount = fn.valueCount;
    for (const slot of split.slots) this.homes.set(slot, this.newHome(this.slots[slot]!.name, slot));
  }

  /** The instructions `build` emits, in which `proven` are Numbers or, where `isNumber` is false, are none. */
  scope(build: () => void, proven: readonly Parts[] = [], isNumber = true): IrInstr[] {
    const outer = { out: this.out, proven: this.proven };
    this.out = [];
    if (proven.length > 0)
      this.proven = new Map([...outer.proven, ...proven.map((parts) => [parts, isNumber] as const)]);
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
    if (parts.whole || this.proven.get(parts) === false) return parts.other;
    if (this.isNumber(parts)) return this.intrinsic("js.number.box", parts.number, CARRIER);
    let thenValue!: IrValueId;
    const then = this.scope(() => (thenValue = this.intrinsic("js.number.box", parts.number, CARRIER)));
    const cond = parts.isNumber as IrValueId;
    return this.emit({ kind: "if", cond, then, thenValue, else: [], elseValue: parts.other } as const, CARRIER);
  }

  private isNumber(parts: Parts): boolean {
    return parts.isNumber === true || this.proven.get(parts) === true;
  }

  private visit(instr: IrInstr, known: Known): void {
    const home =
      instr.kind === "slot.write" || instr.kind === "slot.read" ? this.homes.get(instr.slotIndex) : undefined;
    if (home && instr.kind === "slot.write") {
      const parts = this.partsOf(instr.value);
      this.write(home, parts);
      known.set(instr.slotIndex, parts);
    } else if (home && instr.kind === "slot.read") {
      const parts = known.get(instr.slotIndex) ?? this.read(home);
      known.set(instr.slotIndex, parts);
      this.parts.set(instr.result!, parts);
    } else if (instr.kind === "if" || instr.kind === "if.stmt") this.branch(instr, known);
    else if (!this.takesParts(instr)) this.keep(instr, known);
  }

  /** Whether the parts of its operand answer `instr`. Learns what the result of another one is. */
  private takesParts(instr: IrInstr): boolean {
    if (instr.kind === "binary" && instr.op === "i32.and") {
      const proven = [instr.lhs, instr.rhs].flatMap((side) => this.proves.get(side) ?? []);
      if (proven.length > 0) this.proves.set(instr.result!, proven);
    }
    if (instr.kind === "coerce.to_externref" && isCarrier(instr.resultType)) {
      const parts = this.parts.get(instr.value);
      if (parts) this.parts.set(instr.result!, parts);
      return parts !== undefined;
    }
    if (instr.kind !== "intrinsic" || instr.provider) return false;
    const operand = instr.args[0]!;
    if (instr.id === "js.number.box")
      this.parts.set(instr.result!, { isNumber: true, number: operand, other: instr.result!, whole: true });
    const parts = this.parts.get(operand);
    if (!parts) return false;
    if (instr.id === "js.value.is_number") {
      this.proves.set(instr.result!, [parts]);
      this.tests.set(instr.result!, parts);
      this.rename.set(instr.result!, this.isNumber(parts) ? this.truth() : (parts.isNumber as IrValueId));
      return true;
    }
    if (instr.id !== "js.number.unbox" || !this.isNumber(parts)) return false;
    this.rename.set(instr.result!, parts.number);
    return true;
  }

  private keep(instr: IrInstr, known: Known): void {
    // A loop's body also runs after itself, and a handler after any part of its body.
    this.forget(instr, known);
    const next = mapNestedBuffers(instr, (buffer) => this.scope(() => this.visitAll(buffer, new Map(known))));
    this.out.push(this.withCarriers(next));
  }

  private forget(instr: IrInstr, known: Known): void {
    for (const slot of effectsOf(instr, this.effects).writeSlots) known.delete(slot);
  }

  private branch(instr: IrInstrIf | IrInstrIfStmt, known: Known): void {
    const arm =
      (buffer: readonly IrInstr[], proven: readonly Parts[], isNumber: boolean): ArmOf =>
      (value) => {
        const build = () => {
          this.visitAll(buffer, new Map(known));
          value?.();
        };
        return this.scope(build, proven, isNumber);
      };
    const tested = this.tests.get(instr.cond);
    const then = arm(instr.then, this.proves.get(instr.cond) ?? [], true);
    const otherwise = arm(instr.else, tested ? [tested] : [], false);
    if (instr.kind === "if.stmt") this.out.push({ ...instr, then: then(), else: otherwise() });
    else if (this.split.joins.has(instr)) this.splitJoin(instr, then, otherwise);
    else {
      // The value of an arm is put together in the arm.
      let { thenValue, elseValue } = instr;
      const thenArm = then(() => (thenValue = this.carrier(thenValue)));
      const elseArm = otherwise(() => (elseValue = this.carrier(elseValue)));
      this.out.push({ ...instr, then: thenArm, thenValue, else: elseArm, elseValue });
    }
    this.forget(instr, known);
  }

  private splitJoin({ cond, site, thenValue, elseValue, result }: IrInstrIf, then: ArmOf, otherwise: ArmOf): void {
    const home = this.newHome("joined");
    const store = (value: IrValueId) => () => this.write(home, this.partsOf(value));
    const arms = { then: then(store(thenValue)), else: otherwise(store(elseValue)) };
    this.out.push({ kind: "if.stmt", cond, ...arms, result: null, resultType: null, site });
    this.parts.set(result!, this.read(home));
  }

  /** `instr` with its operands that are in parts put together. */
  private withCarriers(instr: IrInstr): IrInstr {
    const split = directUses(instr).filter((value) => this.parts.has(value));
    return renameDirectOperands(instr, new Map(split.map((value) => [value, this.carrier(value)])));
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
    return { isNumber, number: this.emit(join, F64), other: value, whole: true };
  }

  private write(home: Home, { isNumber, number, other }: Parts): void {
    const write = (slotIndex: number, value: IrValueId) =>
      this.out.push({ kind: "slot.write", slotIndex, value, result: null, resultType: null });
    write(home.isNumber, isNumber === true ? this.truth() : isNumber);
    write(home.number, number);
    // The slot's old carrier is as good as any beside a Number, so its box need not be made.
    if (isNumber !== true) write(home.other, other);
  }

  private read(home: Home): Parts {
    const read = (slotIndex: number, type: IrType) => this.emit({ kind: "slot.read", slotIndex } as const, type);
    const [isNumber, number, other] = [read(home.isNumber, I32), read(home.number, F64), read(home.other, CARRIER)];
    return { isNumber, number, other, whole: false };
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

  private truth(): IrValueId {
    return this.emit({ kind: "const", value: { kind: "i32", value: 1 } } as const, I32);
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

/** Builds an arm of an `if`; `value` runs at its end. */
type ArmOf = (value?: () => void) => IrInstr[];

/** `rename` with every chain of names followed to its end; a name is only given to a value after its own. */
function settled(rename: ReadonlyMap<IrValueId, IrValueId>): ReadonlyMap<IrValueId, IrValueId> {
  const ends = new Map<IrValueId, IrValueId>();
  for (const [value, next] of rename) ends.set(value, ends.get(next) ?? next);
  return ends;
}

export function splitBoxedNumbers(fn: IrFunction): IrFunction {
  const homes = numberHomesOf(fn);
  if (homes.slots.size === 0 && homes.joins.size === 0) return fn;
  const splitter = new NumberSplitter(fn, homes);
  const block = fn.blocks[0]!;
  const carriers = new Map<IrValueId, IrValueId>();
  const instrs = splitter.scope(() => {
    splitter.visitAll(block.instrs, new Map());
    for (const value of collectTerminatorUses(block)) carriers.set(value, splitter.carrier(value));
  });
  const rename = settled(splitter.rename);
  const terminator = renameTerminatorOperands(renameTerminatorOperands(block.terminator, carriers), rename);
  return {
    ...fn,
    valueCount: splitter.valueCount,
    slots: splitter.slots,
    blocks: [{ ...block, instrs: instrs.map((instr) => renameInstrOperands(instr, rename)), terminator }],
  };
}
