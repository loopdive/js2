// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10016) Lets one instruction fill or copy the elements of a number buffer that a loop stores one by one:
 *
 *     if (to - i >= many && i < to && <the elements lie in the buffer>) { fill(a, i, value, to - i); i = to; }
 *     for (; i < to; i++) if (i < 576) a[i] = value;
 *
 * The loop stays for what the test in front of it turns down, and otherwise finds itself done.
 *
 * It follows the passes that ask what the program stores, which know nothing of `buffer.fill` and `buffer.copy`.
 */
import { bulkLoopOf, type BulkLoop } from "../analysis/bulk-loops.js";
import { isIrLoop, slotSsaOf } from "../analysis/slot-ssa.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { forEachInstr, irValueTypes } from "../analysis/value-types.js";
import type { IrBinop, IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import { NewValues } from "./new-values.js";
import { RecomputedValues } from "./recomputed-values.js";
import { rewriteBlocks } from "./rewriting.js";

const NOTHING = { result: null, resultType: null } as const;

/** The least numbers of elements that one instruction stores faster than a loop. */
export interface BulkElements {
  readonly fill: number;
  readonly copy: number;
}

export function storeInBulk(fn: IrFunction, least: BulkElements): IrFunction {
  let stores = false;
  forEachInstr(fn, ({ kind }) => {
    stores ||= kind === "buffer.set";
  });
  const ssa = stores ? slotSsaOf(fn) : undefined;
  if (!ssa) return fn;
  const [facts, types] = [{ defs: definitionsOf(fn), ssa }, irValueTypes(fn)];
  const added = new NewValues(fn.valueCount);
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const bulk = isIrLoop(instr) ? bulkLoopOf(instr, facts, types) : undefined;
    const many = bulk?.source ? least.copy : least.fill;
    if (bulk && bulk.store.buffer.length >= many) new BulkStore(bulk, instr, added).emit(many, out);
    out.push(instr);
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: added.valueCount };
}

/** What runs in front of the loop. */
class BulkStore {
  /** What the first pass of the loop computes. */
  private readonly first: RecomputedValues;

  constructor(
    private readonly bulk: BulkLoop,
    private readonly loop: IrInstr,
    private readonly added: NewValues,
  ) {
    const computed = new Map(
      [...bulk.inside].flatMap((instr) => (instr.result === null ? [] : [[instr.result, instr]])),
    );
    this.first = new RecomputedValues(computed, added);
  }

  /** `many` is the least number of elements to store at once. */
  emit(many: number, out: IrInstr[]): void {
    const { slot, bound, inclusive } = this.bulk.range;
    const start = this.added.word({ kind: "slot.read", slotIndex: slot }, this.loop, out);
    const last = this.first.of(bound, out);
    const end = inclusive ? this.word("i32.add", last, this.constant(1, out), out) : last;
    const count = this.word("i32.sub", end, start, out);
    const checks: IrInstr[] = [];
    const runs = this.word(inclusive ? "i32.le_s" : "i32.lt_s", start, last, checks);
    const isPossible = this.conditions(count, checks).reduce(
      (all, condition) => this.word("i32.and", all, condition, checks),
      runs,
    );
    const stores: IrInstr[] = [];
    this.store(count, stores);
    stores.push({ kind: "slot.write", slotIndex: slot, value: end, ...NOTHING });
    this.branch(isPossible, stores, checks);
    // A short loop gets no further. A count below zero is a large one here.
    this.branch(this.word("i32.ge_u", count, this.constant(many, out), out), checks, out);
  }

  /** That all elements lie where the loop tests that they do, and a copy reads none that it has stored before. */
  private conditions(count: IrValueId, out: IrInstr[]): IrValueId[] {
    const { store, source, tests } = this.bulk;
    const conditions = tests.flatMap(({ index, end }) => {
      const length = this.constant(end | 0, out);
      const room = this.word("i32.sub", length, count, out);
      return [this.word("i32.le_u", count, length, out), this.word("i32.le_u", this.first.of(index, out), room, out)];
    });
    if (source?.buffer.id === store.buffer.id)
      conditions.push(this.word("i32.le_u", this.first.of(store.index, out), this.first.of(source.index, out), out));
    return conditions;
  }

  private store(count: IrValueId, out: IrInstr[]): void {
    const { store, source } = this.bulk;
    const { buffer, site } = store;
    const index = this.first.of(store.index, out);
    if (source) {
      const sourceIndex = this.first.of(source.index, out);
      out.push({ kind: "buffer.copy", buffer, index, source: source.buffer, sourceIndex, count, ...NOTHING, site });
    } else {
      const value = this.first.of(store.newValue, out);
      out.push({ kind: "buffer.fill", buffer, index, value, count, ...NOTHING, site });
    }
  }

  private branch(cond: IrValueId, then: readonly IrInstr[], out: IrInstr[]): void {
    out.push({ kind: "if.stmt", cond, then, else: [], ...NOTHING, site: this.loop.site });
  }

  private word(op: IrBinop, lhs: IrValueId, rhs: IrValueId, out: IrInstr[]): IrValueId {
    return this.added.word({ kind: "binary", op, lhs, rhs }, this.loop, out);
  }

  private constant(value: number, out: IrInstr[]): IrValueId {
    return this.added.constantWord(value, this.loop, out);
  }
}
