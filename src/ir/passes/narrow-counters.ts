// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Stores proven loop counters as `i32` (#7683).
//
// `countersOf` proves that a slot always holds an int32. This pass acts on
// it: the slot becomes an `i32` local, and every other user keeps seeing the
// `f64` it saw before, through a `f64.convert_i32_s` of the read, which is the
// identity on an int32.
//
// (#8667) What is computed from such a read and always is an int32 too gets an
// `i32` twin next to it. A step stores the twin of its sum, a comparison of
// two such values or of one with an integer constant compares in `i32`, and a
// user that truncates the `f64` back to `i32` (an element index) takes the
// twin.
//
// (#8382) An `i32` the front end already has (a counter it stores as one,
// #3741: `i++`; a length) arrives here widened, and is treated like a read.
//
// The `f64` values nobody uses any more, and the twins nobody uses, die in the
// following hygiene round.

import { signedNumberComparison } from "../../shared/contracts/dynamic-operator-helpers.js";
import { countersOf } from "../analysis/induction.js";
import { int32Range } from "../analysis/integer-range.js";
import { slotSsaOf } from "../analysis/slot-ssa.js";
import { definitionsOf, int32Constant, IntegerRanges } from "../analysis/value-ranges.js";
import {
  asValueId,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrBinop,
  type IrInstrBinary,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { renameInstrOperands, renameTerminatorOperands } from "./inline-small.js";

const I32: IrType = { kind: "val", val: { kind: "i32" } };

export function narrowCounters(fn: IrFunction): IrFunction {
  const ssa = slotSsaOf(fn);
  if (!ssa) return fn;
  const defs = definitionsOf(fn);
  const ranges = new IntegerRanges(defs, ssa);
  const counters = countersOf(fn, ranges);
  const block = fn.blocks[0]!;
  let valueCount = fn.valueCount;
  const fresh = (): IrValueId => asValueId(valueCount++);
  const twins = new Map<IrValueId, IrValueId>();
  /** The `i32` that `value` is at no cost: its twin, or any `i32` the front end widened itself. */
  const wordOf = (value: IrValueId): IrValueId | undefined => {
    const def = defs.get(value);
    return twins.get(value) ?? (def?.kind === "unary" && def.op === "f64.convert_i32_s" ? def.rand : undefined);
  };
  /** The twin that stands in for each truncation of an `f64` value. */
  const truncated = new Map<IrValueId, IrValueId>();
  let changed = counters.size > 0;

  /** The `i32` that `value`, always an int32, is for `user`. What computes it goes to `out`. */
  const int32Of = (value: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId => {
    const word = wordOf(value);
    if (word !== undefined) return word;
    const constant = int32Constant(defs.get(value));
    const result = fresh();
    const { site } = user;
    out.push(
      constant === undefined
        ? { kind: "unary", op: "i32.trunc_sat_f64_s", rand: value, result, resultType: I32, site }
        : { kind: "const", value: { kind: "i32", value: constant }, result, resultType: I32, site },
    );
    return result;
  };

  /** The same operation on the `i32` values of the operands. */
  const inInt32 = (instr: IrInstrBinary, op: IrBinop, out: IrInstr[]): IrInstrBinary => ({
    ...instr,
    op,
    lhs: int32Of(instr.lhs, instr, out),
    rhs: int32Of(instr.rhs, instr, out),
  });

  const isCheap = (value: IrValueId): boolean =>
    wordOf(value) !== undefined || int32Constant(defs.get(value)) !== undefined;
  const isInt32 = (value: IrValueId): boolean => int32Range(ranges.rangeOf(value)) !== undefined;

  const rewriteBinary = (instr: IrInstrBinary, out: IrInstr[]): void => {
    const { lhs, rhs, result } = instr;
    const hasWord = wordOf(lhs) !== undefined || wordOf(rhs) !== undefined;
    const comparison = signedNumberComparison(instr.op);
    if (hasWord && comparison && isCheap(lhs) && isCheap(rhs)) {
      changed = true;
      out.push(inInt32(instr, comparison, out));
      return;
    }
    const arithmetic = INT32_ARITHMETIC.get(instr.op);
    if (hasWord && arithmetic && [lhs, rhs, result!].every(isInt32)) {
      const twin = fresh();
      out.push({ ...inInt32(instr, arithmetic, out), result: twin, resultType: I32 });
      twins.set(result!, twin);
    }
    out.push(instr);
  };

  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const out: IrInstr[] = [];
    for (const instr of buffer) {
      if (instr.kind === "slot.read" && counters.has(instr.slotIndex)) {
        const { result, resultType, site } = instr;
        const read = fresh();
        twins.set(result!, read);
        out.push({ ...instr, result: read, resultType: I32 });
        out.push({ kind: "unary", op: "f64.convert_i32_s", rand: read, result, resultType, site });
      } else if (instr.kind === "slot.write" && counters.has(instr.slotIndex)) {
        out.push({ ...instr, value: int32Of(instr.value, instr, out) });
      } else if (instr.kind === "unary" && instr.op === "i32.trunc_sat_f64_s" && twins.has(instr.rand)) {
        truncated.set(instr.result!, twins.get(instr.rand)!);
        changed = true;
      } else if (instr.kind === "binary") rewriteBinary(instr, out);
      else out.push(mapNestedBuffers(instr, rewrite));
    }
    return out;
  };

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

const INT32_ARITHMETIC: ReadonlyMap<IrBinop, IrBinop> = new Map([
  ["f64.add", "i32.add"],
  ["f64.sub", "i32.sub"],
  ["f64.mul", "i32.mul"],
]);
