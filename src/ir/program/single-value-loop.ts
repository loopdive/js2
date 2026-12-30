// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10608) Run a guarded one-element for-of without a loop. The slow arm uses
 * the ordinary step. Both arms stay inside the original IteratorClose handlers. */
import {
  IR_DYN_ITERATOR_CLOSE,
  IR_DYN_ITERATOR_CLOSE_THROW,
  IR_DYN_ITERATOR_OPEN_SINGLE,
  IR_DYN_ITERATOR_STEP,
  IR_DYN_ITERATOR_VALUE,
} from "../../shared/contracts/dynamic-for-of-helper.js";
import { CopyBudget, LabelRanges, LoopCopy, type CopyLabels } from "../analysis/loop-copies.js";
import { rowOf } from "../core/instruction-fields.js";
import { isBranch, suspendsFunction } from "../core/node-questions.js";
import { forEachInstrDeep, mapNestedBuffers, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { readSlot, statementIf, writeSlot } from "../core/statements.js";
import { forkAllocInInstr } from "../analysis/alloc-registry.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { dynamicIteratorStep, familyTest, FAMILY_CODES, slotsOf, writeDone } from "./dynamic-iterator-record.js";
import { isRuntimeCall } from "./dynamic-realm-calls.js";
import { CARRIER } from "./dynamic-value-types.js";
import { atPlaceOf } from "./expansion-places.js";

type Region = Extract<IrInstr, { kind: "try" }>;
type Lower = (body: readonly IrInstr[]) => readonly IrInstr[];

/** A single step, its value, and exactly the two closes emitted by iterateDynamic. */
function iteration(b: ObjectStaticBuilders, region: Region, uses: ReadonlyMap<IrValueId, number>) {
  const [loop] = region.body;
  if (region.body.length !== 1 || loop?.kind !== "for.loop" || loop.params?.length || loop.update.length) return;
  const [step] = loop.cond;
  if (loop.cond.length !== 1 || !isRuntimeCall(step, IR_DYN_ITERATOR_STEP) || step.result !== loop.condValue) return;
  const id = step.args[0]!;
  if (!isRuntimeCall(b.definitions.get(id), IR_DYN_ITERATOR_OPEN_SINGLE)) return;
  if (uses.get(id) !== 4 || uses.get(loop.condValue) !== 1) return;
  const reads = (call: IrInstr | undefined, symbol: string) => isRuntimeCall(call, symbol) && call.args[0] === id;
  if (
    reads(loop.body[0], IR_DYN_ITERATOR_VALUE) &&
    reads(region.catchClause?.body[0], IR_DYN_ITERATOR_CLOSE_THROW) &&
    reads(region.finallyBody?.[0], IR_DYN_ITERATOR_CLOSE)
  )
    return { loop, step, id };
}

/** A jump could target the loop being removed. Leave nested control flow
 * except simple conditionals and any suspension on the normal path. */
function admits(body: readonly IrInstr[], budget: CopyBudget): boolean {
  let size = 0;
  let simple = true;
  for (const root of body) {
    forEachInstrDeep(root, (instr) => {
      size++;
      const row = rowOf(instr.kind);
      if (row.control || row.anySlots || (row.buffers.length && !isBranch(instr))) simple = false;
    });
    if (!simple || !budget.allows(size)) return false;
  }
  return budget.take(size);
}

/** Keep slots shared so catch and finally see writes that preceded an exception. */
class SingleBody extends LoopCopy {
  constructor(
    labels: CopyLabels,
    private readonly b: ObjectStaticBuilders,
  ) {
    super(labels, b.fresh);
  }

  turn(body: readonly IrInstr[], id: IrValueId, slow: IrInstr): IrInstr[] {
    const b = this.b;
    const slots = slotsOf(b, id);
    const single = familyTest(b, slots)(FAMILY_CODES.single);
    const item = b.fresh();
    const take = [
      readSlot(slots.iterator, item, CARRIER),
      writeSlot(slots.value, item),
      ...body.flatMap((i) => this.copied(i)),
      ...writeDone(b, slots, true),
    ];
    return [...single.instrs, statementIf(single.is, take, [slow])];
  }

  protected copied(instr: IrInstr): IrInstr[] {
    return [forkAllocInInstr(this.renamed(instr), this.b.allocations)];
  }
}

export function singleValueLoops(fn: IrFunction, b: ObjectStaticBuilders, uses: ReadonlyMap<IrValueId, number>) {
  const budget = new CopyBudget();
  let labels: LabelRanges | undefined;
  return (region: Region, lower: Lower): IrInstr | undefined => {
    const plan = iteration(b, region, uses);
    if (!plan || suspendsFunction(fn)) return;
    const { loop, step, id } = plan;
    const body = lower(loop.body);
    const separate = admits(body, budget);
    const slow = { ...loop, body, cond: atPlaceOf(step, dynamicIteratorStep(b, step, separate)) };
    const turns = separate ? new SingleBody((labels ??= new LabelRanges(fn)).next(), b).turn(body, id, slow) : [slow];
    return mapNestedBuffers(region, (part) => (part === region.body ? turns : lower(part)));
  };
}
