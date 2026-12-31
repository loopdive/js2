// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9925) Where the values and the slots of a function are used, as lists of rows and of values. The rows are those of
 * `packed` as it was: a step that changes it asks before its first change.
 */
import { stateSlotsOf } from "../analysis/effects.js";
import { Kind } from "./codes.js";
import { Part } from "./fixed-parts.js";
import { NumberLists } from "./number-lists.js";
import type { PackedFunction } from "./packed-function.js";

export class Users {
  /** The instructions that use each value, once for each operand. */
  readonly users: NumberLists;
  /** The values that are read from each slot, and those that are written to it. */
  readonly reads: NumberLists;
  readonly writes: NumberLists;
  /** 1 for a slot that is an f64 and that only its reads and writes touch. */
  readonly isPlainSlot: Uint8Array;
  /** 1 for a value that a block hands on, to its successor or to the caller. */
  readonly isPassedOn: Uint8Array;

  constructor(packed: PackedFunction) {
    const slots = packed.fn.slots ?? [];
    this.isPlainSlot = new Uint8Array(slots.length);
    for (const { index, type } of slots) if (type.kind === "f64") this.isPlainSlot[index] = 1;
    for (const { stringBuilder } of slots) {
      const bound = stringBuilder?.presize?.boundSlot;
      if (bound !== undefined) this.isPlainSlot[bound] = 0;
    }
    const users: number[] = [];
    const reads: number[] = [];
    const writes: number[] = [];
    packed.forEachInstruction((instr) => {
      const start = packed.uses[instr]!;
      const end = start + packed.useCount[instr]!;
      for (let use = start; use < end; use++) users.push(packed.operands[use]!, instr);
      const kind = packed.kindOf(instr);
      if (kind === Kind["slot.read"]) reads.push(packed.slotOf(instr), packed.result[instr]!);
      else if (kind === Kind["slot.write"]) writes.push(packed.slotOf(instr), packed.operands[start]!);
      else if (packed.flagsOf(instr) & Part.keepsState)
        for (const slot of stateSlotsOf(packed.sources[instr]!)) this.isPlainSlot[slot] = 0;
    });
    this.isPassedOn = new Uint8Array(packed.allValues);
    packed.markTerminatorUses(this.isPassedOn, true);
    packed.markTerminatorUses(this.isPassedOn, false);
    this.users = new NumberLists(packed.allValues, users);
    this.reads = new NumberLists(slots.length, reads);
    this.writes = new NumberLists(slots.length, writes);
  }
}
