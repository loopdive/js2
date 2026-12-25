// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { copiesInto, numberBoxes, numberJoins, numberSlots, type NumberJoin } from "../analysis/number-homes.js";
import { isNeedlessShortcut, isNumberReader, testedAsNumbers, type NumberTests } from "../analysis/tested-numbers.js";
import {
  collectTerminatorUses,
  directUses,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIntrinsic,
  type IrInstrSlotRead,
  type IrInstrSlotWrite,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { I31_DIFFERENCE_MISS } from "../../shared/contracts/dynamic-operator-helpers.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";
import { type Arm, CARRIER, F64, I32, type Parts, PartsCode, type Where } from "./number-parts.js";

/** The slots beside that of a split variable, which holds what is no number. */
interface NumberSlots {
  readonly number: number;
  readonly isNumber: number;
}
/** What `fn` keeps apart. */
interface Homes {
  readonly boxes: ReadonlyMap<IrValueId, IrValueId>;
  readonly joins: ReadonlyMap<IrValueId, NumberJoin>;
  readonly slots: ReadonlySet<number>;
  readonly tests: NumberTests;
}

class NumberSplitter {
  readonly #homes: Homes;
  readonly #parts = new Map<IrValueId, Parts>();
  readonly #numberSlots = new Map<number, NumberSlots>();
  /** The values that go by another name. */
  readonly #names = new Map<IrValueId, IrValueId>();
  /** The values whose number test the arms around the instruction passed. */
  readonly #numbers: IrValueId[] = [];
  readonly #slots: IrSlotDef[];
  readonly #code: PartsCode;

  constructor(fn: IrFunction, homes: Homes) {
    this.#homes = homes;
    this.#code = new PartsCode(fn.valueCount);
    this.#slots = [...(fn.slots ?? [])];
    for (const index of homes.slots) {
      const { name } = this.#slots[index]!;
      const slot = (suffix: string, kind: "f64" | "i32"): number =>
        this.#slots.push({ index: this.#slots.length, name: `${name}.${suffix}`, type: { kind } }) - 1;
      this.#numberSlots.set(index, { number: slot("number", "f64"), isNumber: slot("isNumber", "i32") });
    }
  }

  apply(fn: IrFunction): IrFunction {
    const blocks = fn.blocks.map((block) => {
      const instrs = this.#rewrite(block.instrs);
      const boxed = this.#boxed(collectTerminatorUses(block), {}, instrs);
      const terminator = renameTerminatorOperands(renameTerminatorOperands(block.terminator, boxed), this.#names);
      return { ...block, instrs, terminator };
    });
    return { ...fn, blocks, valueCount: this.#code.valueCount, ...(this.#slots.length > 0 && { slots: this.#slots }) };
  }

  /** The parts of `join`, whose arms are those of `whole`. */
  #splitJoin({ instr: { result }, side, number }: NumberJoin, whole: IrInstrIf, out: IrInstr[]): void {
    const { cond } = whole;
    const type = whole.resultType!;
    const rest = this.#code.fresh();
    const none = this.#code.constant({ kind: "null", ty: type }, type, whole);
    const other: Arm = side === "then" ? [whole.else, whole.elseValue] : [whole.then, whole.thenValue];
    let raw = this.#names.get(number) ?? number;
    // An arm that only makes the box has its number from outside.
    if (whole[side].some(({ result }) => result !== whole[`${side}Value`])) {
      const zero = this.#code.constant({ kind: "f64", value: 0 }, F64, whole);
      const chosen = this.#code.fresh();
      out.push(
        this.#code.choose({ cond, side }, [whole[side], raw], zero, { ...whole, result: chosen, resultType: F64 }),
      );
      raw = chosen;
    }
    out.push(this.#code.choose({ cond, side }, none, other, { ...whole, result: rest }));
    this.#parts.set(result!, { cond, side, raw, rest });
  }

  #readSlot(instr: IrInstrSlotRead, { number, isNumber }: NumberSlots, out: IrInstr[]): void {
    const [raw, cond, rest] = [this.#code.fresh(), this.#code.fresh(), this.#code.fresh()];
    out.push(
      { ...instr, slotIndex: number, result: raw, resultType: F64 },
      { ...instr, slotIndex: isNumber, result: cond, resultType: I32 },
      { ...instr, result: rest },
    );
    this.#parts.set(instr.result!, { cond, side: "then", raw, rest, exact: true });
  }

  #writeSlot(instr: IrInstrSlotWrite, { number, isNumber }: NumberSlots, out: IrInstr[]): void {
    const [test, raw, rest] = this.#apart(instr, out);
    const store = (slotIndex: number, value: IrValueId): IrInstr => ({ ...instr, slotIndex, value });
    out.push(store(isNumber, test), store(number, raw), store(instr.slotIndex, rest));
  }

  /** The number test of the value that `instr` writes, the number, and what holds the value where it is none. */
  #apart(instr: IrInstrSlotWrite, out: IrInstr[]): [IrValueId, IrValueId, IrValueId] {
    const add = ([instrs, value]: Arm): IrValueId => {
      out.push(...instrs);
      return value;
    };
    const { value } = instr;
    const boxed = this.#homes.boxes.get(value);
    if (boxed !== undefined)
      return [
        add(this.#code.constant({ kind: "i32", value: 1 }, I32, instr)),
        this.#names.get(boxed) ?? boxed,
        add(this.#code.constant({ kind: "null", ty: CARRIER }, CARRIER, instr)),
      ];
    const parts = this.#parts.get(value);
    if (parts?.exact) return [parts.cond, parts.raw, parts.rest];
    const rest = parts?.rest ?? value;
    const test = this.#code.intrinsic("js.value.is_number", rest, I32, instr);
    if (parts === undefined) {
      const cond = add(test);
      return [cond, add(this.#code.numberWhere(cond, rest, instr)), value];
    }
    const [isNumber, raw] = [this.#code.fresh(), this.#code.fresh()];
    const yes = this.#code.constant({ kind: "i32", value: 1 }, I32, instr);
    out.push(this.#code.choose(parts, yes, test, { result: isNumber, resultType: I32, site: instr.site }));
    const other = this.#code.numberWhere(isNumber, rest, instr);
    out.push(this.#code.choose(parts, [[], parts.raw], other, { result: raw, resultType: F64, site: instr.site }));
    return [isNumber, raw, rest];
  }

  /** The number test or the unbox `instr` of a value in `parts`. */
  #readNumber(instr: IrInstrIntrinsic, parts: Parts, out: IrInstr[]): void {
    const isTest = instr.id === "js.value.is_number";
    if (parts.exact && (isTest || this.#numbers.includes(instr.args[0]!))) {
      this.#names.set(instr.result!, isTest ? parts.cond : parts.raw);
      return;
    }
    const number: Arm = isTest ? this.#code.constant({ kind: "i32", value: 1 }, I32, instr) : [[], parts.raw];
    out.push(
      this.#code.choose(parts, number, this.#code.intrinsic(instr.id, parts.rest, instr.resultType!, instr), instr),
    );
  }

  /** Boxes the numbers of the split values among `values` again, at the end of `out`: what each of these is then. */
  #boxed(values: readonly IrValueId[], where: Where, out: IrInstr[]): ReadonlyMap<IrValueId, IrValueId> {
    const boxed = new Map<IrValueId, IrValueId>();
    for (const value of new Set(values)) {
      const parts = this.#parts.get(value);
      if (parts) boxed.set(value, this.#code.whole(parts, where, out));
    }
    return boxed;
  }

  /** The arm `ops` of an `if`, which runs where the number tests of `passed` hold. */
  #arm(ops: readonly IrInstr[], passed: readonly IrValueId[]): IrInstr[] {
    const depth = this.#numbers.length;
    this.#numbers.push(...passed);
    const body = this.#rewrite(ops);
    this.#numbers.length = depth;
    return body;
  }

  #rewriteIf(instr: Extract<IrInstr, { kind: "if" | "if.stmt" }>, out: IrInstr[]): void {
    const cond = this.#names.get(instr.cond) ?? instr.cond;
    const then = this.#arm(instr.then, this.#homes.tests.of.get(instr.cond) ?? []);
    const otherwise = this.#arm(instr.else, []);
    if (instr.kind === "if.stmt") {
      out.push({ ...instr, cond, then, else: otherwise });
      return;
    }
    const valueIn = (body: IrInstr[], value: IrValueId): IrValueId =>
      this.#boxed([value], instr, body).get(value) ?? this.#names.get(value) ?? value;
    const [thenValue, elseValue] = [valueIn(then, instr.thenValue), valueIn(otherwise, instr.elseValue)];
    const whole = { ...instr, cond, then, thenValue, else: otherwise, elseValue };
    const join = this.#homes.joins.get(instr.result!);
    if (join) this.#splitJoin(join, whole, out);
    else out.push(whole);
  }

  #rewrite(ops: readonly IrInstr[]): IrInstr[] {
    const out: IrInstr[] = [];
    for (const instr of ops) {
      const parts = isNumberReader(instr) ? this.#parts.get(instr.args[0]!) : undefined;
      const slots =
        instr.kind === "slot.read" || instr.kind === "slot.write" ? this.#numberSlots.get(instr.slotIndex) : undefined;
      if (isNeedlessShortcut(instr, (value) => this.#parts.has(value))) {
        const { result, resultType, site } = instr;
        out.push({ kind: "const", value: { kind: "i32", value: I31_DIFFERENCE_MISS }, result, resultType, site });
      } else if (parts) this.#readNumber(instr as IrInstrIntrinsic, parts, out);
      else if (slots && instr.kind === "slot.read") this.#readSlot(instr, slots, out);
      else if (slots) this.#writeSlot(instr as IrInstrSlotWrite, slots, out);
      else if (instr.kind === "if" || instr.kind === "if.stmt") this.#rewriteIf(instr, out);
      else {
        const boxed = this.#boxed(directUses(instr), instr, out);
        const inner = mapNestedBuffers(instr, (nested) => this.#rewrite(nested));
        // The value a loop tests gets its name in the loop.
        out.push(renameDirectOperands(renameDirectOperands(inner, boxed), this.#names));
      }
    }
    return out;
  }
}

/**
 * (#9048) A computation with an unknown operand is an `if`: the sum of two numbers, boxed, or what the general addition
 * answers. The next operation tests that value for a number and unboxes it. Here such an `if` becomes two with its
 * condition, one for the number and one for the other value, and (#9066) a local variable that holds such values
 * becomes three, so between an operation that gives a number and one that takes it there is no box.
 */
export function splitNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const boxes = numberBoxes(fn);
  if (boxes.size === 0) return fn;
  const joins = numberJoins(fn, boxes);
  const slots = numberSlots(fn, (value) => boxes.has(value) || joins.has(value));
  let tests: NumberTests;
  let before: number;
  do {
    before = joins.size;
    tests = testedAsNumbers(fn, new Set(joins.keys()), copiesInto(slots));
    for (const value of joins.keys()) if (!tests.tested.has(value) || tests.boxes.has(value)) joins.delete(value);
  } while (joins.size !== before);
  if (joins.size === 0 && slots.size === 0) return fn;
  return new NumberSplitter(fn, { boxes, joins, slots, tests }).apply(fn);
}
