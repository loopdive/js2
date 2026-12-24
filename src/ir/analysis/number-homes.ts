// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where a function should keep a Number beside its dynamic value instead of in it.
 *
 * A variable of no known type holds the carrier, so a Number that is computed is boxed when it is stored and taken out
 * again by the next operator. A home (a slot, or the result of an `if`) can hold the same value in three parts: whether
 * it is a Number, that Number, and the carrier of anything else. Then the box is only made where something needs the
 * carrier itself. This analysis finds the homes that gain by it: a boxed Number is stored in them, an operator asks
 * whether they hold one, and the places that need the carrier are not reached more often than the boxes that go away.
 */
import {
  collectTerminatorUses,
  directUses,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrValueId,
} from "../core/nodes.js";
import { suspendsFunction } from "../core/node-questions.js";
import type { IrType } from "../core/types.js";
import { effectsOf, stateSlotsOf } from "./effects.js";

/** The dynamic value's carrier. */
export const isCarrier = (type: IrType | null | undefined): boolean =>
  type?.kind === "val" && type.val.kind === "externref" && !type.typeRef;

/** Tests of a carrier that every Number answers with no. */
export const NOT_A_NUMBER_TESTS: ReadonlySet<string> = new Set([
  "js.value.is_string",
  "js.value.is_boolean",
  "js.value.is_function",
]);

/** The carrier `instr` asks about its kind, where that needs no box: `is_number`, or a test every Number fails. */
export function askedKind(instr: IrInstr): { readonly value: IrValueId; readonly number: boolean } | undefined {
  if (instr.kind === "unary") return instr.op === "ref.is_null" ? { value: instr.rand, number: false } : undefined;
  if (instr.kind !== "intrinsic" || instr.provider) return undefined;
  const number = instr.id === "js.value.is_number";
  return number || NOT_A_NUMBER_TESTS.has(instr.id) ? { value: instr.args[0]!, number } : undefined;
}

export interface NumberHomes {
  readonly slots: ReadonlySet<number>;
  readonly joins: ReadonlySet<IrInstrIf>;
  /** The boxed Numbers no loop inside needs, so each arm that needs the box can make it. */
  readonly boxes: ReadonlySet<IrValueId>;
}

/** How much more often a loop's body is taken to run than the code around it. */
const LOOP_WEIGHT = 8;

interface Use {
  asked: boolean;
  /** How often the carrier itself is needed, outside an arm that already knows what kind it is. */
  whole: number;
  /** The weight of the innermost place that needs the carrier. */
  innermost: number;
  /** The homes the value is stored in, with how often. */
  readonly stored: [home: number | IrInstrIf, weight: number][];
}

class CarrierUses {
  /** The boxed Numbers, with the weight of the place that makes each. */
  readonly boxes = new Map<IrValueId, number>();
  readonly joins = new Map<IrValueId, IrInstrIf>();
  readonly reads = new Map<number, IrValueId[]>();
  readonly writes = new Map<number, [value: IrValueId, weight: number][]>();
  readonly stateSlots = new Set<number>();
  private readonly uses = new Map<IrValueId, Use>();
  private readonly originals = new Map<IrValueId, IrValueId>();
  /** The carriers that a true condition proves to be Numbers. */
  private readonly asks = new Map<IrValueId, readonly IrValueId[]>();

  constructor(fn: IrFunction) {
    const block = fn.blocks[0]!;
    this.walk(block.instrs, 1, new Set());
    for (const value of collectTerminatorUses(block)) this.need(value, 1, false);
  }

  /** The value a plain copy of a carrier copies. */
  original(value: IrValueId): IrValueId {
    return this.originals.get(value) ?? value;
  }

  useOf(value: IrValueId): Use {
    const original = this.original(value);
    let use = this.uses.get(original);
    if (!use) this.uses.set(original, (use = { asked: false, whole: 0, innermost: 0, stored: [] }));
    return use;
  }

  private need(value: IrValueId, weight: number, tested: boolean): void {
    const use = this.useOf(value);
    if (!tested) use.whole += weight;
    use.innermost = Math.max(use.innermost, weight);
  }

  private walk(buffer: readonly IrInstr[], weight: number, tested: ReadonlySet<IrValueId>): void {
    for (const instr of buffer) {
      this.record(instr, weight, tested);
      const known = instr.kind === "if" || instr.kind === "if.stmt" ? this.asks.get(instr.cond) : undefined;
      const inside = known ? new Set([...tested, ...known]) : tested;
      const loops = instr.kind.endsWith(".loop") || instr.kind.startsWith("forof.");
      forEachNestedBuffer(instr, (nested) => this.walk(nested, loops ? weight * LOOP_WEIGHT : weight, inside));
    }
  }

  private record(instr: IrInstr, weight: number, tested: ReadonlySet<IrValueId>): void {
    for (const slot of stateSlotsOf(instr)) this.stateSlots.add(slot);
    const asked = askedKind(instr);
    if (asked) {
      if (!asked.number) return;
      this.useOf(asked.value).asked = true;
      this.asks.set(instr.result!, [this.original(asked.value)]);
    } else if (instr.kind === "binary" && instr.op === "i32.and") {
      this.asks.set(
        instr.result!,
        [instr.lhs, instr.rhs].flatMap((side) => this.asks.get(side) ?? []),
      );
    } else if (instr.kind === "coerce.to_externref" && isCarrier(instr.resultType)) {
      this.originals.set(instr.result!, this.original(instr.value));
    } else if (instr.kind === "slot.write") {
      this.useOf(instr.value).stored.push([instr.slotIndex, weight]);
      entry(this.writes, instr.slotIndex).push([instr.value, weight]);
    } else {
      if (instr.kind === "slot.read") entry(this.reads, instr.slotIndex).push(instr.result!);
      if (instr.kind === "intrinsic" && instr.id === "js.number.box" && !instr.provider)
        this.boxes.set(instr.result!, weight);
      if (instr.kind === "if" && isCarrier(instr.resultType)) {
        this.joins.set(instr.result!, instr);
        for (const arm of [instr.thenValue, instr.elseValue]) this.useOf(arm).stored.push([instr, weight]);
      }
      const condition = instr.kind === "if" ? instr.cond : undefined;
      for (const value of directUses(instr)) {
        const isArm = instr.kind === "if" && value !== condition;
        if (!isArm) this.need(value, weight, tested.has(this.original(value)));
      }
    }
  }

  /** Whether `value` is a boxed Number, or an arm of the `if` that answers it ends with one. */
  holdsBox(value: IrValueId): boolean {
    const original = this.original(value);
    const join = this.joins.get(original);
    return [original, join?.thenValue, join?.elseValue].some((held) => held !== undefined && this.boxes.has(held));
  }
}

function entry<K, V>(map: Map<K, V[]>, key: K): V[] {
  let list = map.get(key);
  if (!list) map.set(key, (list = []));
  return list;
}

const NONE: NumberHomes = { slots: new Set(), joins: new Set(), boxes: new Set() };

/** The homes of `fn` that keep their Number in parts. */
export function numberHomesOf(fn: IrFunction): NumberHomes {
  if (fn.blocks.length !== 1 || suspendsFunction(fn)) return NONE;
  const effects = new Map();
  if (fn.blocks[0]!.instrs.some((instr) => effectsOf(instr, effects).allSlots)) return NONE;
  const uses = new CarrierUses(fn);
  if (uses.boxes.size === 0) return NONE;
  const homes = new Set<number | IrInstrIf>();
  for (const { index, type } of fn.slots ?? [])
    if (type.kind === "externref" && !uses.stateSlots.has(index)) homes.add(index);
  for (const join of uses.joins.values())
    if (uses.holdsBox(join.result!) && ![join.then, join.else].some((arm) => arm.at(-1)?.kind === "br.label"))
      homes.add(join);

  const isSplit = ([home]: Use["stored"][number]) => homes.has(home);
  const whole = (value: IrValueId): number => {
    const { whole, stored } = uses.useOf(value);
    return stored.reduce((sum, store) => (isSplit(store) ? sum : sum + store[1]), whole);
  };
  const gains = (home: number | IrInstrIf): boolean => {
    if (typeof home !== "number") {
      const { asked, stored } = uses.useOf(home.result!);
      return (asked || stored.some(isSplit)) && whole(home.result!) === 0;
    }
    const values = uses.reads.get(home) ?? [];
    const boxed = (uses.writes.get(home) ?? []).reduce(
      (sum, [v, weight]) => (uses.holdsBox(v) ? sum + weight : sum),
      0,
    );
    return (
      boxed > 0 &&
      values.some((value) => uses.useOf(value).asked) &&
      values.reduce((sum, value) => sum + whole(value), 0) <= boxed
    );
  };
  // A home that is not split needs the carriers stored in it, which can take the gain from another one.
  for (let before = -1; before !== homes.size; ) {
    before = homes.size;
    for (const home of homes) if (!gains(home)) homes.delete(home);
  }
  const slots = new Set([...homes].filter((home) => typeof home === "number"));
  const joins = new Set([...homes].filter((home) => typeof home !== "number"));
  const sunk = [...uses.boxes].filter(([box, weight]) => {
    const { innermost, stored } = uses.useOf(box);
    return [innermost, ...stored.map((store) => (isSplit(store) ? 0 : store[1]))].every((need) => need <= weight);
  });
  return { slots, joins, boxes: new Set(sunk.map(([box]) => box)) };
}
