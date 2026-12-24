// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { numberBoxes, numberJoins, numberSlots, type NumberJoin, type Side } from "../analysis/number-homes.js";
import { isNumberReader, testedAsNumbers, type NumberTests } from "../analysis/tested-numbers.js";
import {
  directUses,
  mapNestedBuffers,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIntrinsic,
  type IrInstrSlotRead,
  type IrInstrSlotWrite,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";

const [I32, F64, CARRIER] = [irVal({ kind: "i32" }), irVal({ kind: "f64" }), irVal({ kind: "externref" })];

/** What stands for a value: where `cond` leads to `side` the number `raw`, else `rest`. */
interface Parts {
  readonly cond: IrValueId;
  readonly side: Side;
  readonly raw: IrValueId;
  readonly rest: IrValueId;
  /** `rest` is no number, so `cond` is the number test. */
  readonly exact?: true;
}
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

type Arm = readonly [instrs: readonly IrInstr[], value: IrValueId];
type Into = Pick<IrInstr, "result" | "resultType" | "site">;
type Where = Pick<IrInstr, "site">;

class NumberSplitter {
  readonly #homes: Homes;
  readonly #parts = new Map<IrValueId, Parts>();
  readonly #numberSlots = new Map<number, NumberSlots>();
  /** The values that go by another name. */
  readonly #names = new Map<IrValueId, IrValueId>();
  /** The values whose number test the arms around the instruction passed. */
  readonly #numbers: IrValueId[] = [];
  readonly #slots: IrSlotDef[];
  #valueCount: number;

  constructor(fn: IrFunction, homes: Homes) {
    this.#homes = homes;
    this.#valueCount = fn.valueCount;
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
      return { ...block, instrs, terminator: renameTerminatorOperands(block.terminator, this.#names) };
    });
    return { ...fn, blocks, valueCount: this.#valueCount, ...(this.#slots.length > 0 && { slots: this.#slots }) };
  }

  #fresh(): IrValueId {
    return this.#valueCount++ as IrValueId;
  }

  #constant(value: IrConst, resultType: IrType, { site }: Where): Arm {
    const result = this.#fresh();
    return [[{ kind: "const", value, result, resultType, site }], result];
  }

  #intrinsic(id: IrInstrIntrinsic["id"], arg: IrValueId, resultType: IrType, { site }: Where): Arm {
    const result = this.#fresh();
    return [[{ kind: "intrinsic", id, version: 1, args: [arg], result, resultType, site }], result];
  }

  /** `boxed` where `cond` leads to `side`, else `other`, into the result of `into`. */
  #choose({ cond, side }: Pick<Parts, "cond" | "side">, boxed: Arm, other: Arm, into: Into): IrInstr {
    const [[then, thenValue], [otherwise, elseValue]] = side === "then" ? [boxed, other] : [other, boxed];
    const { result, resultType, site } = into;
    return { kind: "if", cond, then, thenValue, else: otherwise, elseValue, result, resultType, site };
  }

  /** The parts of `join`, whose arms are those of `whole`. */
  #splitJoin({ instr: { result }, side, number }: NumberJoin, whole: IrInstrIf, out: IrInstr[]): void {
    const { cond } = whole;
    const type = whole.resultType!;
    const rest = this.#fresh();
    const none = this.#constant({ kind: "null", ty: type }, type, whole);
    const other: Arm = side === "then" ? [whole.else, whole.elseValue] : [whole.then, whole.thenValue];
    let raw = this.#names.get(number) ?? number;
    // An arm that only boxes has its number from outside.
    if (whole[side].length > 1) {
      const zero = this.#constant({ kind: "f64", value: 0 }, F64, whole);
      const chosen = this.#fresh();
      out.push(this.#choose({ cond, side }, [whole[side], raw], zero, { ...whole, result: chosen, resultType: F64 }));
      raw = chosen;
    }
    out.push(this.#choose({ cond, side }, none, other, { ...whole, result: rest }));
    this.#parts.set(result!, { cond, side, raw, rest });
  }

  #readSlot(instr: IrInstrSlotRead, { number, isNumber }: NumberSlots, out: IrInstr[]): void {
    const [raw, cond, rest] = [this.#fresh(), this.#fresh(), this.#fresh()];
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
        add(this.#constant({ kind: "i32", value: 1 }, I32, instr)),
        this.#names.get(boxed) ?? boxed,
        add(this.#constant({ kind: "null", ty: CARRIER }, CARRIER, instr)),
      ];
    const parts = this.#parts.get(value);
    if (parts?.exact) return [parts.cond, parts.raw, parts.rest];
    const rest = parts?.rest ?? value;
    const test = this.#intrinsic("js.value.is_number", rest, I32, instr);
    const unboxedWhere = (cond: IrValueId): Arm => {
      const raw = this.#fresh();
      const unboxed = this.#intrinsic("js.number.unbox", rest, F64, instr);
      const zero = this.#constant({ kind: "f64", value: 0 }, F64, instr);
      const into = { result: raw, resultType: F64, site: instr.site };
      return [[this.#choose({ cond, side: "then" }, unboxed, zero, into)], raw];
    };
    if (parts === undefined) {
      const cond = add(test);
      return [cond, add(unboxedWhere(cond)), value];
    }
    const [isNumber, raw] = [this.#fresh(), this.#fresh()];
    const yes = this.#constant({ kind: "i32", value: 1 }, I32, instr);
    out.push(this.#choose(parts, yes, test, { result: isNumber, resultType: I32, site: instr.site }));
    const other = unboxedWhere(isNumber);
    out.push(this.#choose(parts, [[], parts.raw], other, { result: raw, resultType: F64, site: instr.site }));
    return [isNumber, raw, rest];
  }

  /** The number test or the unbox `instr` of a value in `parts`. */
  #readNumber(instr: IrInstrIntrinsic, parts: Parts, out: IrInstr[]): void {
    const isTest = instr.id === "js.value.is_number";
    if (parts.exact && (isTest || this.#numbers.includes(instr.args[0]!))) {
      this.#names.set(instr.result!, isTest ? parts.cond : parts.raw);
      return;
    }
    const number: Arm = isTest ? this.#constant({ kind: "i32", value: 1 }, I32, instr) : [[], parts.raw];
    out.push(this.#choose(parts, number, this.#intrinsic(instr.id, parts.rest, instr.resultType!, instr), instr));
  }

  /** Boxes the numbers of the split values among `values` again, at the end of `out`, and names what they are then. */
  #boxed(values: readonly IrValueId[], where: Where, out: IrInstr[]): ReadonlyMap<IrValueId, IrValueId> {
    const split = values.filter((value) => this.#parts.has(value));
    if (split.length === 0) return this.#names;
    const names = new Map(this.#names);
    for (const value of new Set(split)) {
      const parts = this.#parts.get(value)!;
      const whole = this.#fresh();
      const box = this.#intrinsic("js.number.box", parts.raw, CARRIER, where);
      out.push(this.#choose(parts, box, [[], parts.rest], { result: whole, resultType: CARRIER, site: where.site }));
      names.set(value, whole);
    }
    return names;
  }

  /** The arm `ops` of an `if`, which runs where the tests of `passed` hold, with its value. */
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
    const boxedIn = (value: IrValueId, body: IrInstr[]) => this.#boxed([value], instr, body).get(value) ?? value;
    const [thenValue, elseValue] = [boxedIn(instr.thenValue, then), boxedIn(instr.elseValue, otherwise)];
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
      if (parts) this.#readNumber(instr as IrInstrIntrinsic, parts, out);
      else if (slots && instr.kind === "slot.read") this.#readSlot(instr, slots, out);
      else if (slots) this.#writeSlot(instr as IrInstrSlotWrite, slots, out);
      else if (instr.kind === "if" || instr.kind === "if.stmt") this.#rewriteIf(instr, out);
      else {
        const names = this.#boxed(directUses(instr), instr, out);
        const inner = mapNestedBuffers(instr, (nested) => this.#rewrite(nested));
        // The value a loop tests gets its name in the loop.
        out.push(
          renameDirectOperands(inner, names === this.#names ? this.#names : new Map([...this.#names, ...names])),
        );
      }
    }
    return out;
  }
}

/**
 * (#9048) A computation with an unknown operand is an `if`: the sum of two numbers, boxed, or what the general addition
 * answers. The next operation tests that value for a number and unboxes it. Here such an `if` becomes two with its
 * condition, one for the number and one for the other value, and (#9066) a local variable that holds such values becomes
 * three, so between an operation that gives a number and one that takes it there is no box.
 */
export function splitNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const boxes = numberBoxes(fn);
  if (boxes.size === 0) return fn;
  const joins = numberJoins(fn, boxes);
  const slots = numberSlots(fn, (value) => boxes.has(value) || joins.has(value));
  const isCopy = (instr: IrInstr) => instr.kind === "slot.write" && slots.has(instr.slotIndex);
  const tests = testedAsNumbers(fn, new Set(joins.keys()), isCopy);
  for (const value of joins.keys()) if (!tests.passed.has(value)) joins.delete(value);
  if (joins.size === 0 && slots.size === 0) return fn;
  return new NumberSplitter(fn, { boxes, joins, slots, tests }).apply(fn);
}
