// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Stores proven loop counters as `i32` (#7683).
//
// `countersOf` proves that a slot always holds an int32. This pass acts on
// it: the slot becomes an `i32` local, its step becomes `i32.add`, and a
// comparison against an integer constant becomes an `i32` comparison. Every
// other user keeps seeing the `f64` it saw before, through a
// `f64.convert_i32_s` of the read, which is the identity on an int32. A user
// that truncates it back to `i32` (an element index) takes the read itself.
//
// (#8382) An `i32` the front end already has (a counter it stores as one,
// #3741: `i++`; a length) arrives here widened. Its comparisons are rewritten
// the same way.
//
// The `f64` step and constants it replaces are left in place and die in the
// following hygiene round.

import { signedNumberComparison } from "../../shared/contracts/dynamic-operator-helpers.js";
import { countersOf, definitionsOf, int32Constant, type CounterWrite } from "../analysis/induction.js";
import { slotSsaOf } from "../analysis/slot-ssa.js";
import {
  asValueId,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrSlotWrite,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { renameInstrOperands, renameTerminatorOperands } from "./inline-small.js";

const I32: IrType = { kind: "val", val: { kind: "i32" } };

export function narrowCounters(fn: IrFunction): IrFunction {
  const ssa = slotSsaOf(fn);
  if (!ssa) return fn;
  const defs = definitionsOf(fn);
  const counters = countersOf(fn, ssa, defs);
  const block = fn.blocks[0]!;
  let valueCount = fn.valueCount;
  const fresh = (): IrValueId => asValueId(valueCount++);
  /** The `i32` value of each rewritten counter read, keyed by the read's original `f64` result. */
  const narrowed = new Map<IrValueId, IrValueId>();
  /** The `i32` that `value` widens: a rewritten counter read, or any `i32` the front end widened itself. */
  const wordOf = (value: IrValueId): IrValueId | undefined => {
    const def = defs.get(value);
    return narrowed.get(value) ?? (def?.kind === "unary" && def.op === "f64.convert_i32_s" ? def.rand : undefined);
  };
  /** The `i32` read that stands in for each truncation of a counter's `f64` value. */
  const truncated = new Map<IrValueId, IrValueId>();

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

  let changed = counters.size > 0;
  /** `counter <cmp> integer constant` in either operand order, as an `i32` comparison. */
  const rewriteCompare = (compare: IrInstrBinary): IrInstr[] | undefined => {
    const op = signedNumberComparison(compare.op);
    const lhs = wordOf(compare.lhs);
    const rhs = wordOf(compare.rhs);
    const other = int32Constant(defs.get(lhs === undefined ? compare.lhs : compare.rhs));
    if (!op || (lhs === undefined) === (rhs === undefined) || other === undefined) return undefined;
    changed = true;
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
      if (instr.kind === "unary" && instr.op === "i32.trunc_sat_f64_s" && narrowed.has(instr.rand)) {
        truncated.set(instr.result!, narrowed.get(instr.rand)!);
        return [];
      }
      if (instr.kind === "binary") return rewriteCompare(instr) ?? [instr];
      return [mapNestedBuffers(instr, rewrite)];
    });

  const instrs = rewrite(block.instrs);
  if (!changed) return fn;
  return {
    ...fn,
    valueCount,
    slots: fn.slots?.map((slot) => (counters.has(slot.index) ? { ...slot, type: { kind: "i32" } } : slot)),
    blocks: [
      {
        ...block,
        instrs: instrs.map((instr) => renameInstrOperands(instr, truncated)),
        terminator: renameTerminatorOperands(block.terminator, truncated),
      },
    ],
  };
}
