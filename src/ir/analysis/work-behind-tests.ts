// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10111, #10997) Which part of a run through usual arms can wait until the run has made all its tests. */
import { isBranch } from "../core/node-questions.js";
import { directUses, forEachInstrDeep, type IrInstr, type IrValueId } from "../core/nodes.js";
import { effectsOf, type IrEffects } from "./effects.js";
import { joinMemory, memoryOverlaps, NO_MEMORY, touchesMemory } from "./memory-kinds.js";
import { isNumberBox } from "./number-homes.js";
import { isIrLoop, type IrLoop } from "./slot-ssa.js";
import { hasRareArm, usualArm, type IrBranch } from "./usual-arms.js";

/**
 * What a run through the usual arms does behind its last test, so that it can be given up at each test as if it had not
 * begun: its stores, and what needs them. The tests are those in front of a usual arm and those of its answer behind it.
 */
export class WorkBehindTests {
  readonly behind = new Set<IrInstr>();
  private readonly values = new Set<IrValueId>();
  private readonly slots = new Set<number>();
  private stored = NO_MEMORY;

  constructor(
    private readonly effects: Map<IrInstr, IrEffects>,
    private readonly testsAnswer: (branch: IrBranch) => boolean = () => false,
  ) {}

  /** Whether `value` is known behind the last test only. */
  needsStoreFor(value: IrValueId): boolean {
    return this.values.has(value);
  }

  /** Goes on with `instr`. False where a test needs a store of the same run, or where it does more than read and store. */
  takes(instr: IrInstr): boolean {
    const { behind, effects, slots, values } = this;
    if (hasRareArm(instr)) {
      const { instrs, value } = usualArm(instr);
      if (values.has(instr.cond) || !this.takesAll(instrs)) return false;
      if (value === undefined || !values.has(value)) return true;
      values.add(instr.result!);
      return !this.testsAnswer(instr);
    }
    if (isBranch(instr) && someInstr(instr, hasRareArm)) return this.takesArms(instr);
    if (instr.kind === "slot.write") {
      if (values.has(instr.value)) slots.add(instr.slotIndex);
      else slots.delete(instr.slotIndex);
      return true;
    }
    const own = effectsOf(instr, effects);
    if (own.control || own.throws || own.allSlots || own.writes === "any") return false;
    if (someInstr(instr, isIrLoop)) return false;
    // Nobody can tell a boxed number from another one of the same number, and most are for a rare arm alone.
    if (!isNumberBox(instr) && (own.creates || someInstr(instr, ({ alloc }) => alloc !== undefined))) return false;
    if (!this.needsStore(instr, own)) return true;
    behind.add(instr);
    if (instr.result !== null) values.add(instr.result);
    for (const slot of own.writeSlots) slots.add(slot);
    this.stored = joinMemory(this.stored, own.writes);
    return true;
  }

  takesAll(buffer: readonly IrInstr[]): boolean {
    return buffer.every((instr) => this.takes(instr));
  }

  /** The arms may hold tests themselves, as long as nothing is stored in them or in front of them. */
  private takesArms({ then, else: otherwise }: IrBranch): boolean {
    const { behind } = this;
    return behind.size === 0 && this.takesAll(then) && this.takesAll(otherwise) && behind.size === 0;
  }

  private needsStore(instr: IrInstr, { reads, writes, readSlots, writeSlots }: IrEffects): boolean {
    const { slots, stored, values } = this;
    return (
      touchesMemory(writes) ||
      memoryOverlaps(reads, stored) ||
      [...readSlots, ...writeSlots].some((slot) => slots.has(slot)) ||
      someInstr(instr, (part) => directUses(part).some((value) => values.has(value)))
    );
  }
}

/** The same for the turns of `loop`, whose condition is a test too. Nothing where one can't be given up at each test. */
export function workBehindTests(
  loop: IrLoop,
  body: readonly IrInstr[],
  testsAnswer: (branch: IrBranch) => boolean,
  effects: Map<IrInstr, IrEffects>,
): ReadonlySet<IrInstr> | undefined {
  const work = new WorkBehindTests(effects, testsAnswer);
  const isTest = work.takesAll(loop.cond) && !work.needsStoreFor(loop.condValue);
  return isTest && work.takesAll(body) ? work.behind : undefined;
}

/** Whether `holds` for the instruction or one inside of it. */
function someInstr(root: IrInstr, holds: (instr: IrInstr) => boolean): boolean {
  let found = false;
  forEachInstrDeep(root, (instr) => (found ||= holds(instr)));
  return found;
}
