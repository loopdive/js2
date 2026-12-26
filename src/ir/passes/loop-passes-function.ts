// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) A function that runs some passes of a loop: those from its first parameter up to, but without, its second. It
 * answers 1. A backend may give it a body that answers 0 instead and runs none of them.
 */
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { SlotFacts } from "../analysis/affine-index.js";
import type { LoopConstant } from "../analysis/loop-constants.js";
import { LOOP_PASSES_ROLE } from "../analysis/loop-passes.js";
import type { LoopRange } from "../analysis/loop-range.js";
import { slotsWrittenIn } from "../analysis/loop-slots.js";
import { type IrLoop, unguarded } from "../analysis/slot-ssa.js";
import {
  asBlockId,
  collectUses,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrGlobalGet,
  type IrInstrSlotRead,
  type IrParam,
  type IrSlotDef,
  type IrType,
  type IrValueId,
} from "../core/nodes.js";
import type { IrSyntheticUnitProvenance } from "../identity.js";
import { RenamedCopy } from "./iteration-groups.js";
import { F64, I32, NewValues } from "./new-values.js";

export interface LoopPasses {
  /**
   * Its third parameter is by how much the counter grows, and the fourth about how much work the whole loop is. Those are
   * for who divides the passes.
   */
  readonly fn: IrFunction;
  readonly provenance: IrSyntheticUnitProvenance;
  /** What its other parameters take. */
  readonly captures: readonly LoopConstant[];
}

/** The `ordinal`th such function that `owner` calls. Each pass writes the slots of the loop before it reads them. */
export function loopPassesFunction(
  owner: IrFunction,
  loop: IrLoop,
  range: LoopRange,
  facts: SlotFacts,
  types: ReadonlyMap<IrValueId, IrType>,
  ordinal: number,
): LoopPasses {
  const identity = { parentId: owner.unitId, role: LOOP_PASSES_ROLE, ordinal } as const;
  const id = createDerivedIrUnitId(identity);
  const { captures, ...parts } = new PassesBody(owner, loop, range, facts, types).built();
  const name = `${owner.name}$passes${ordinal}`;
  const fn: IrFunction = { ...identity, unitId: id, name, resultTypes: [I32], exported: false, ...parts };
  return { fn, provenance: { id, ...identity }, captures };
}

/** The loop with parameters, slots and constants of its own. */
class PassesBody {
  readonly #owner: IrFunction;
  readonly #loop: IrLoop;
  readonly #range: LoopRange;
  readonly #facts: SlotFacts;
  readonly #types: ReadonlyMap<IrValueId, IrType>;
  /** The slots that the loop writes. */
  readonly #written: ReadonlySet<number>;
  readonly #values = new NewValues(0);
  readonly #params: IrParam[] = [];
  readonly #captures: LoopConstant[] = [];
  readonly #slots: IrSlotDef[] = [];
  readonly #ownSlots = new Map<number, number>();
  readonly #globals = new Map<string, IrValueId>();
  readonly #copy = new RenamedCopy(() => this.#values.next(), this.#ownSlots);
  readonly #instrs: IrInstr[] = [];

  constructor(
    owner: IrFunction,
    loop: IrLoop,
    range: LoopRange,
    facts: SlotFacts,
    types: ReadonlyMap<IrValueId, IrType>,
  ) {
    this.#owner = owner;
    this.#loop = loop;
    this.#range = range;
    this.#facts = facts;
    this.#types = types;
    this.#written = slotsWrittenIn(loop);
  }

  built(): Pick<IrFunction, "params" | "blocks" | "slots" | "valueCount"> & Pick<LoopPasses, "captures"> {
    const from = this.#parameter("from", I32);
    const to = this.#parameter("to", I32);
    this.#parameter("step", I32);
    this.#parameter("work", F64);
    this.#adoptSlot(this.#range.slot, () => from);
    this.#adoptAll();
    this.#instrs.push(this.#loopUpTo(to));
    const answer = this.#values.constantWord(1, this.#loop, this.#instrs);
    const block = { id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs: this.#instrs };
    return {
      params: this.#params,
      blocks: [{ ...block, terminator: { kind: "return", values: [answer] } }],
      slots: this.#slots,
      valueCount: this.#values.valueCount,
      captures: this.#captures,
    };
  }

  #parameter(name: string, type: IrType): IrValueId {
    const value = this.#values.next();
    this.#params.push({ value, type, name });
    return value;
  }

  #capture(constant: LoopConstant): IrValueId {
    this.#captures.push(constant);
    return this.#parameter(`captured${this.#captures.length}`, constant.type);
  }

  /** What the loop uses and does not compute itself. */
  #adoptAll(): void {
    const inside = resultsIn(this.#loop);
    forEachInstrDeep(this.#loop, (instr) => {
      if (instr.kind === "global.get") this.#adoptGlobal(instr);
      if (instr.kind === "slot.read") this.#adoptSlot(instr.slotIndex, () => this.#held(instr));
      if (instr.kind === "slot.write") this.#adoptSlot(instr.slotIndex, () => undefined);
      for (const value of collectUses(instr)) if (!inside.has(value)) this.#adopt(value);
    });
  }

  /** What the function calls `value`. A constant stays one, so that the passes behind this one see it. */
  #adopt(value: IrValueId): IrValueId {
    const { values } = this.#copy;
    const def = this.#facts.defs.get(value);
    if (def?.kind === "const") this.#instrs.push(...this.#copy.of(def));
    else if (!values.has(value)) values.set(value, this.#capture({ value, type: this.#types.get(value)! }));
    return values.get(value)!;
  }

  /** Other threads have globals of their own. One that is read twice is one parameter: two arrays would count as distinct. */
  #adoptGlobal({ target, result }: IrInstrGlobalGet): void {
    const { bindingId } = target.binding;
    if (!this.#globals.has(bindingId)) this.#globals.set(bindingId, this.#adopt(result!));
    this.#copy.values.set(result!, this.#globals.get(bindingId)!);
  }

  /** `held` answers what the slot holds in front of the loop, if a pass can see that. */
  #adoptSlot(slot: number, held: () => IrValueId | undefined): void {
    if (this.#ownSlots.has(slot)) return;
    const slotIndex = this.#slots.length;
    this.#ownSlots.set(slot, slotIndex);
    this.#slots.push({ ...this.#owner.slots![slot]!, index: slotIndex });
    const value = held();
    if (value === undefined) return;
    const { site } = this.#loop;
    this.#instrs.push({ kind: "slot.write", slotIndex, value, result: null, resultType: null, site });
  }

  /** What `read` sees in all passes, unless the loop writes the slot. */
  #held({ slotIndex: slot, result, resultType }: IrInstrSlotRead): IrValueId | undefined {
    if (this.#written.has(slot)) return undefined;
    const { defs, ssa } = this.#facts;
    const seen = unguarded(ssa.reaching.get(result!)!);
    const isConstant = seen.kind === "write" && defs.get(seen.write.value)?.kind === "const";
    return isConstant ? this.#adopt(seen.write.value) : this.#capture({ slot, type: resultType! });
  }

  #loopUpTo(to: IrValueId): IrLoop {
    const [copied] = this.#copy.of(this.#loop) as [IrLoop];
    const cond = [...copied.cond];
    const slotIndex = this.#ownSlots.get(this.#range.slot)!;
    const lhs = this.#values.word({ kind: "slot.read", slotIndex }, this.#loop, cond);
    const condValue = this.#values.word({ kind: "binary", op: "i32.lt_s", lhs, rhs: to }, this.#loop, cond);
    return { ...copied, cond, condValue };
  }
}

function resultsIn(loop: IrLoop): ReadonlySet<IrValueId> {
  const results = new Set<IrValueId>();
  forEachInstrDeep(loop, ({ result }) => {
    if (result !== null) results.add(result);
  });
  return results;
}
