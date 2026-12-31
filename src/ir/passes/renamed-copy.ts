// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8394, #9566) A second copy of instructions beside the first one. */
import { mapNestedBuffers, type IrInstr, type IrValueId } from "../nodes.js";
import { renameDirectOperands } from "./inline-small.js";

/** Copies instructions, whose results get new names. */
export class RenamedCopy {
  /** What each value of the old instructions is in the copy. What has one before it is copied needs no copy. */
  readonly values = new Map<IrValueId, IrValueId>();

  constructor(
    protected readonly fresh: () => IrValueId,
    private readonly ownSlot: ReadonlyMap<number, number> = new Map(),
  ) {}

  of(instr: IrInstr): IrInstr[] {
    if (instr.result !== null && this.values.has(instr.result)) return [];
    const nested = mapNestedBuffers(instr, (buffer) => buffer.flatMap((part) => this.of(part)));
    let next = renameDirectOperands(nested, this.values);
    if (next.kind === "slot.read" || next.kind === "slot.write")
      next = { ...next, slotIndex: this.ownSlot.get(next.slotIndex) ?? next.slotIndex };
    if (instr.result === null) return [next];
    const result = this.fresh();
    this.values.set(instr.result, result);
    return this.defined({ ...next, result }, result);
  }

  /** What computes `result` in the copy. */
  protected defined(instr: IrInstr, _result: IrValueId): IrInstr[] {
    return [instr];
  }
}
