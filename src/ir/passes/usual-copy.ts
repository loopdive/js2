// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the copies share that have the usual arms only: those of loops (#9479) and of stretches of code (#10997). */
import type { WrittenSlots } from "../analysis/carried-slots.js";
import { effectsOf } from "../analysis/effects.js";
import { addSlotLike, LoopCopy, type CopyLabels } from "../analysis/loop-copies.js";
import { hasRareArm, usualArm, type IrBranch } from "../analysis/usual-arms.js";
import type { IrInstr, IrInstrSlotRead, IrLabelId, IrSlotDef, IrValueId } from "../core/nodes.js";
import { leave, readSlot, statementIf, writeSlot } from "../core/statements.js";
import type { NewValues } from "./new-values.js";

/** A part of the copy that is being made. */
export interface Place {
  readonly instrs: IrInstr[];
  /** Where a test goes that fails there. */
  readonly wayOut: IrLabelId;
  /** What the tests up to there have found out about their conditions. */
  readonly found: Map<IrValueId, boolean>;
}

export interface UsualWork extends WrittenSlots {
  /** What a run does behind its last test: its stores, and what reads after them what they have written. */
  readonly behindTests: ReadonlySet<IrInstr>;
}

/**
 * A copy that is left at the first test that asks for another arm than the usual one. Up to there it has changed nothing:
 * its stores and the writes to its slots stand behind all tests.
 */
export abstract class UsualCopy<Work extends UsualWork> extends LoopCopy {
  /** What the copy has written to a slot up to this point. */
  protected readonly held = new Map<number, IrValueId>();
  /** What stands behind the last test. */
  protected readonly behindTests: Place;
  /** While the copy makes a branch, the slots that hold what its arms write. */
  private readonly armSlots = new Map<number, number>();
  /** Where the instruction stands whose parts are being copied. */
  private outer: Place;

  constructor(
    protected readonly work: Work,
    protected readonly added: NewValues,
    private readonly slots: IrSlotDef[],
    labels: CopyLabels,
  ) {
    super(labels, () => added.next());
    this.behindTests = { instrs: [], wayOut: labels.exit, found: new Map() };
    this.outer = this.behindTests;
  }

  /** What the copy has in the place of `slot`. */
  protected slotFor(slot: number): number {
    return slot;
  }

  /** Where the copy makes `instr`, which is otherwise at the end of `place`. */
  protected placeOf(instr: IrInstr, place: Place): Place {
    return this.work.behindTests.has(instr) ? this.behindTests : place;
  }

  /** What the copy takes for `answer`, which the usual arm of `branch` gives at `place`. */
  protected answerOf(_branch: IrBranch, answer: IrValueId, _place: Place): IrValueId {
    return answer;
  }

  protected copy(buffer: readonly IrInstr[], place: Place): void {
    for (const instr of buffer) {
      if (hasRareArm(instr))
        this.copyUsualArm(instr, this.placeOf(instr, place), place, (instrs) => this.copy(instrs, place));
      else if (instr.kind === "slot.write") this.held.set(instr.slotIndex, this.valueOf(instr.value));
      else this.copyWithArms(instr, this.placeOf(instr, place));
    }
  }

  /** Writes what the copy holds for its slots up to here. */
  protected heldWrites(site: IrInstr["site"]): IrInstr[] {
    return [...this.work.kept.keys()].flatMap((slot) => {
      const value = this.held.get(slot);
      return value === undefined ? [] : [{ ...writeSlot(this.slotFor(slot), value), site }];
    });
  }

  protected leaveUnless(cond: IrValueId, holds: boolean, { site }: IrInstr, { found, instrs, wayOut }: Place): void {
    if (found.get(cond) === holds) return;
    found.set(cond, holds);
    const exit = [{ ...leave(wayOut), site }];
    instrs.push({ ...(holds ? statementIf(cond, [], exit) : statementIf(cond, exit)), site });
  }

  protected copied(instr: IrInstr): IrInstr[] {
    if (hasRareArm(instr)) {
      const arm: Place = { ...this.outer, instrs: [], found: new Map(this.outer.found) };
      const copyArm = (instrs: readonly IrInstr[]) => arm.instrs.push(...instrs.flatMap((part) => this.copied(part)));
      this.copyUsualArm(instr, arm, arm, copyArm);
      return arm.instrs;
    }
    if (instr.kind === "slot.read") return this.slotRead(instr);
    if (instr.kind !== "slot.write") return [this.renamed(instr)];
    // Without a slot for it nothing reads what the arm writes.
    const slotIndex = this.armSlots.get(instr.slotIndex);
    return slotIndex === undefined ? [] : [{ ...writeSlot(slotIndex, this.valueOf(instr.value)), site: instr.site }];
  }

  /** What an arm writes to a slot is held for the rest of the copy too, so it goes through a slot of its own. */
  private copyWithArms(instr: IrInstr, place: Place): void {
    const { site } = instr;
    const { instrs: out } = place;
    const { writeSlots } = effectsOf(instr);
    this.outer = place;
    for (const [slot, type] of this.work.inArms) {
      if (!writeSlots.has(slot)) continue;
      const armSlot = addSlotLike(this.slots, slot, "arm");
      const before = this.held.get(slot) ?? this.added.next();
      if (!this.held.has(slot)) out.push({ ...readSlot(this.slotFor(slot), before, type), site });
      out.push({ ...writeSlot(armSlot, before), site });
      this.armSlots.set(slot, armSlot);
    }
    out.push(...this.copied(instr));
    for (const [slot, armSlot] of this.armSlots) {
      const after = this.added.next();
      out.push({ ...readSlot(armSlot, after, this.work.inArms.get(slot)!), site });
      this.held.set(slot, after);
    }
    this.armSlots.clear();
  }

  /** A slot that the copy has not written is read where the code reads it, because each test in front says more about it. */
  private slotRead(read: IrInstrSlotRead): IrInstr[] {
    const { slotIndex, result } = read;
    const armSlot = this.armSlots.get(slotIndex);
    if (armSlot !== undefined) return [{ ...read, slotIndex: armSlot, result: this.define(read) }];
    const held = this.held.get(slotIndex);
    if (held === undefined) return [{ ...read, slotIndex: this.slotFor(slotIndex), result: this.define(read) }];
    this.values.set(result!, held);
    return [];
  }

  /** The usual arm behind its test, which stands at `testPlace`, and the answer of the branch at `place`. */
  private copyUsualArm(
    branch: IrBranch,
    testPlace: Place,
    place: Place,
    copyArm: (instrs: readonly IrInstr[]) => void,
  ): void {
    const { holds, instrs, value } = usualArm(branch);
    this.leaveUnless(this.valueOf(branch.cond), holds, branch, testPlace);
    copyArm(instrs);
    if (value !== undefined) this.values.set(branch.result!, this.answerOf(branch, this.valueOf(value), place));
  }
}
