// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Stores proven loop counters as `i32` (#7683).
//
// `countersOf` proves that a slot always holds an int32. This pass acts on
// it: the slot becomes an `i32` local, its step becomes `i32.add`, and a
// comparison against an integer constant becomes an `i32` comparison. Every
// other user keeps seeing the `f64` it saw before, through a
// `f64.convert_i32_s` of the read, which is the identity on an int32.
//
// The `f64` step and constants it replaces are left in place and die in the
// following hygiene round.

import { countersOf, definitionsOf, int32Constant, type CounterWrite } from "../analysis/induction.js";
import { slotSsaOf } from "../analysis/slot-ssa.js";
import {
  asValueId,
  mapNestedBuffers,
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrSlotWrite,
  type IrType,
  type IrValueId,
} from "../nodes.js";

const I32: IrType = { kind: "val", val: { kind: "i32" } };

const I32_COMPARE: Partial<Record<IrBinop, IrBinop>> = {
  "f64.lt": "i32.lt_s",
  "f64.le": "i32.le_s",
  "f64.gt": "i32.gt_s",
  "f64.ge": "i32.ge_s",
  "f64.eq": "i32.eq",
  "f64.ne": "i32.ne",
};

export function narrowCounters(fn: IrFunction): IrFunction {
  const ssa = slotSsaOf(fn);
  if (!ssa) return fn;
  const defs = definitionsOf(fn);
  const counters = countersOf(fn, ssa, defs);
  if (counters.size === 0) return fn;

  const block = fn.blocks[0]!;
  let valueCount = fn.valueCount;
  const fresh = (): IrValueId => asValueId(valueCount++);
  /** The `i32` value of each rewritten counter read, keyed by the read's original `f64` result. */
  const narrowed = new Map<IrValueId, IrValueId>();

  const constant = (value: number, like: IrInstr): IrInstr & { result: IrValueId } => ({
    kind: "const",
    value: { kind: "i32", value },
    result: fresh(),
    resultType: I32,
    site: like.site,
  });

  const rewriteWrite = (write: IrInstrSlotWrite, role: CounterWrite): IrInstr[] => {
    if ("initial" in role) {
      const initial = constant(role.initial, write);
      return [initial, { ...write, value: initial.result }];
    }
    const delta = constant(role.delta, write);
    const sum: IrInstrBinary & { result: IrValueId } = {
      kind: "binary",
      op: "i32.add",
      lhs: narrowed.get(role.read)!,
      rhs: delta.result,
      result: fresh(),
      resultType: I32,
      site: write.site,
    };
    return [delta, sum, { ...write, value: sum.result }];
  };

  /** `counter <cmp> integer constant` in either operand order, as an `i32` comparison. */
  const rewriteCompare = (compare: IrInstrBinary): IrInstr[] | undefined => {
    const op = I32_COMPARE[compare.op];
    const lhs = narrowed.get(compare.lhs);
    const rhs = narrowed.get(compare.rhs);
    const other = int32Constant(defs.get(lhs === undefined ? compare.lhs : compare.rhs));
    if (!op || (lhs === undefined) === (rhs === undefined) || other === undefined) return undefined;
    const bound = constant(other, compare);
    return [bound, { ...compare, op, lhs: lhs ?? bound.result, rhs: rhs ?? bound.result }];
  };

  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    buffer.flatMap((instr): IrInstr[] => {
      if (instr.kind === "slot.read" && counters.has(instr.slotIndex)) {
        const read = fresh();
        narrowed.set(instr.result!, read);
        return [
          { ...instr, result: read, resultType: I32 },
          {
            kind: "unary",
            op: "f64.convert_i32_s",
            rand: read,
            result: instr.result,
            resultType: instr.resultType,
            site: instr.site,
          },
        ];
      }
      if (instr.kind === "slot.write" && counters.has(instr.slotIndex)) {
        return rewriteWrite(instr, counters.get(instr.slotIndex)!.get(instr)!);
      }
      if (instr.kind === "binary") return rewriteCompare(instr) ?? [instr];
      return [mapNestedBuffers(instr, rewrite)];
    });

  const instrs = rewrite(block.instrs);
  return {
    ...fn,
    valueCount,
    slots: fn.slots!.map((slot) => (counters.has(slot.index) ? { ...slot, type: { kind: "i32" } } : slot)),
    blocks: [{ ...block, instrs }],
  };
}
