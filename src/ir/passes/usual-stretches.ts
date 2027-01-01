// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10997) A copy of a stretch of code that has its usual arms only:
 *
 *     done: {
 *       copy: { if (!(i in v)) break copy; if (!(j in v)) break copy; …; v[i] = …; v[j] = …; break done; }
 *       the code as it was
 *     }
 *
 * `analysis/usual-stretches.ts` finds the stretches. What later code uses goes through a slot, which both write.
 */
import type { CopyLabels } from "../analysis/loop-copies.js";
import type { UsualStretch } from "../analysis/usual-stretches.js";
import type { IrInstr, IrSlotDef, IrValueId } from "../core/nodes.js";
import { labeledBlock, leave, readSlot, writeSlot } from "../core/statements.js";
import type { IrType } from "../core/types.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { addAround, renameOperands } from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import type { NewValues } from "./new-values.js";
import { type Place, UsualCopy } from "./usual-copy.js";

interface Outcome {
  readonly value: IrValueId;
  readonly type: IrType;
  readonly slot: number;
}

export class StretchCopy extends UsualCopy<UsualStretch> {
  private readonly outcomes: readonly Outcome[];

  constructor(stretch: UsualStretch, added: NewValues, slots: IrSlotDef[], labels: CopyLabels) {
    super(stretch, added, slots, labels);
    this.outcomes = [...stretch.results].map(([value, type]) => {
      const slot = slots.length;
      slots.push({ index: slot, name: `usual${slot}`, type: type.val, typeRef: type.typeRef });
      return { value, type, slot };
    });
  }

  /** Adds the copy to `out`, the code itself behind it, and what later code uses of both. */
  addWith(packed: PackedFunction, { first }: BufferWriter, out: BufferWriter): void {
    const { labels, outcomes, work } = this;
    const { site } = work.instrs[0]!;
    const values = [...outcomes.map(({ value }) => value), ...work.again.map(({ result }) => result!)];
    const own = new Map(values.map((value) => [value as number, packed.newValue()]));
    packed.forEach(first, (row) => {
      const renamed = own.get(packed.result[row]!);
      if (renamed !== undefined) packed.setResult(row, renamed);
      renameOperands(packed, packed.uses[row]!, packed.useCount[row]!, own);
    });
    const both = new BufferWriter(packed);
    both.push({ ...labeledBlock(labels.exit, [...this.usualRun(), { ...leave(labels.done), site }]), site });
    both.append(first);
    for (const { value, slot } of outcomes) both.push({ ...writeSlot(slot, own.get(value) as IrValueId), site });
    out.add(addAround(packed, { ...labeledBlock(labels.done, []), site }, both.first));
    for (const { value, type, slot } of outcomes) out.push({ ...readSlot(slot, value, type), site });
    for (const instr of work.again) out.push(instr);
  }

  private usualRun(): IrInstr[] {
    const { behindTests, labels, outcomes, work } = this;
    const { site } = work.instrs[0]!;
    const tests: Place = { instrs: [], wayOut: labels.exit, found: new Map() };
    this.copy(work.instrs, tests);
    const written = outcomes.map(({ value, slot }) => ({ ...writeSlot(slot, this.valueOf(value)), site }));
    return [...tests.instrs, ...behindTests.instrs, ...this.heldWrites(site), ...written];
  }
}
