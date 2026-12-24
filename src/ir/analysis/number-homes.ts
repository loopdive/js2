// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where a loop should keep a Number beside its dynamic value instead of in it.
 *
 * A variable of no known type holds the carrier, so a Number that is computed is boxed when it is stored and taken out
 * again by the next operator. A home (a slot, or the result of an `if`) can hold the same value in three parts: whether
 * it is a Number, that Number, and the carrier of anything else. Then the box is only made where something needs the
 * carrier itself. This analysis finds the homes that gain by it: a loop stores a boxed Number in them, an operator asks
 * whether they hold one, and the places that need the carrier are not reached more often than the boxes that go away.
 * Outside a loop a box is made once, which the code for three parts does not pay for.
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

export interface NumberHomes {
  readonly slots: ReadonlySet<number>;
  readonly joins: ReadonlySet<IrInstrIf>;
}

/** How much more often a loop's body is taken to run than the code around it. */
const LOOP_WEIGHT = 8;

type Home = number | IrInstrIf;

interface Use {
  asked: boolean;
  /** How often the carrier itself is needed, outside an arm that already knows what kind it is. */
  whole: number;
  /** The homes the value is stored in, with how often. */
  readonly stored: [home: Home, weight: number][];
}

class CarrierUses {
  readonly boxes = new Set<IrValueId>();
  /** The `if`s that answer a carrier, with how often each runs. */
  readonly joins = new Map<IrValueId, readonly [join: IrInstrIf, weight: number]>();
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
    for (const value of collectTerminatorUses(block)) this.useOf(value).whole++;
  }

  /** The value a plain copy of a carrier copies. */
  private original(value: IrValueId): IrValueId {
    return this.originals.get(value) ?? value;
  }

  useOf(value: IrValueId): Use {
    const original = this.original(value);
    let use = this.uses.get(original);
    if (!use) this.uses.set(original, (use = { asked: false, whole: 0, stored: [] }));
    return use;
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
    if (instr.kind === "slot.write") {
      this.useOf(instr.value).stored.push([instr.slotIndex, weight]);
      entry(this.writes, instr.slotIndex).push([instr.value, weight]);
    } else if (instr.kind === "slot.read") {
      entry(this.reads, instr.slotIndex).push(instr.result!);
    } else if (instr.kind === "coerce.to_externref" && isCarrier(instr.resultType)) {
      this.originals.set(instr.result!, this.original(instr.value));
    } else if (instr.kind === "intrinsic" && instr.id === "js.value.is_number" && !instr.provider) {
      this.useOf(instr.args[0]!).asked = true;
      this.asks.set(instr.result!, [this.original(instr.args[0]!)]);
    } else if (instr.kind === "binary" && instr.op === "i32.and") {
      const proven = [instr.lhs, instr.rhs].flatMap((side) => this.asks.get(side) ?? []);
      if (proven.length > 0) this.asks.set(instr.result!, proven);
    } else if (instr.kind === "if" && isCarrier(instr.resultType)) {
      this.joins.set(instr.result!, [instr, weight]);
      for (const arm of [instr.thenValue, instr.elseValue]) this.useOf(arm).stored.push([instr, weight]);
    } else {
      if (instr.kind === "intrinsic" && instr.id === "js.number.box" && !instr.provider) this.boxes.add(instr.result!);
      for (const value of directUses(instr)) if (!tested.has(this.original(value))) this.useOf(value).whole += weight;
    }
  }

  /** Whether `value` is a boxed Number, or an arm of the `if` that answers it ends with one. */
  holdsBox(value: IrValueId): boolean {
    const original = this.original(value);
    const join = this.joins.get(original)?.[0];
    return [original, join?.thenValue, join?.elseValue].some((held) => held !== undefined && this.boxes.has(held));
  }
}

function entry<K, V>(map: Map<K, V[]>, key: K): V[] {
  let list = map.get(key);
  if (!list) map.set(key, (list = []));
  return list;
}

const NONE: NumberHomes = { slots: new Set(), joins: new Set() };

/** The homes of `fn` that keep their Number in parts. */
export function numberHomesOf(fn: IrFunction): NumberHomes {
  if (fn.blocks.length !== 1 || suspendsFunction(fn)) return NONE;
  const effects = new Map();
  if (fn.blocks[0]!.instrs.some((instr) => effectsOf(instr, effects).allSlots)) return NONE;
  const uses = new CarrierUses(fn);
  if (uses.boxes.size === 0) return NONE;
  const homes = new Set<Home>();
  for (const { index, type } of fn.slots ?? [])
    if (type.kind === "externref" && !uses.stateSlots.has(index)) homes.add(index);
  for (const [result, [join, weight]] of uses.joins)
    if (weight > 1 && uses.holdsBox(result) && ![join.then, join.else].some((arm) => arm.at(-1)?.kind === "br.label"))
      homes.add(join);

  const isSplit = ([home]: Use["stored"][number]) => homes.has(home);
  const whole = (value: IrValueId): number => {
    const { whole, stored } = uses.useOf(value);
    return stored.reduce((sum, store) => (isSplit(store) ? sum : sum + store[1]), whole);
  };
  const gains = (home: Home): boolean => {
    if (typeof home !== "number") {
      const { asked, stored } = uses.useOf(home.result!);
      return (asked || stored.some(isSplit)) && whole(home.result!) === 0;
    }
    const values = uses.reads.get(home) ?? [];
    const boxed = (uses.writes.get(home) ?? []).filter(([value]) => uses.holdsBox(value)).map(([, weight]) => weight);
    return (
      Math.max(0, ...boxed) > 1 &&
      values.some((value) => uses.useOf(value).asked) &&
      values.reduce((sum, value) => sum + whole(value), 0) <= boxed.reduce((sum, weight) => sum + weight, 0)
    );
  };
  // A home that is not split needs the carriers stored in it, which can take the gain from another one.
  for (let before = -1; before !== homes.size; ) {
    before = homes.size;
    for (const home of homes) if (!gains(home)) homes.delete(home);
  }
  return {
    slots: new Set([...homes].filter((home) => typeof home === "number")),
    joins: new Set([...homes].filter((home) => typeof home !== "number")),
  };
}
