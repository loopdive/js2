// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9356) Has a program check at run time what the compiler has proven, and end with a trap where a proof is wrong. Such
 * a proof otherwise shows only where the program happens to answer wrongly.
 *
 * It takes the place of `narrowIntegers`: a number computed as an i32 always is one, whatever the proof said. So a
 * checked program computes with f64 and does not test the narrowed code itself, which the ordinary build does. Its
 * counters are f64 too, so no loop is unrolled or widened (#8495).
 */
import type { IntegerRange } from "../analysis/integer-range.js";
import type { ProgramRanges } from "../analysis/program-ranges.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import {
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrInstrBufferGet,
  type IrInstrBufferSet,
  type IrInstrVecGet,
  type IrInstrVecSet,
  type IrValueId,
  mapArray,
  mapNestedBuffers,
} from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { NewValues } from "./new-values.js";

const NOTHING = { result: null, resultType: null } as const;

type ElementAccess = IrInstrBufferGet | IrInstrBufferSet | IrInstrVecGet | IrInstrVecSet;

/** Takes what `narrowIntegers` takes. */
export function checkProofs(functions: readonly IrFunction[], program: ProgramRanges): readonly IrFunction[] {
  return functions.map((fn) => (fn.asyncPlan ? fn : new ProofChecks(fn, program.rangesOf(fn)).apply()));
}

class ProofChecks {
  private readonly added: NewValues;

  constructor(
    private readonly fn: IrFunction,
    private readonly ranges: IntegerRanges,
  ) {
    this.added = new NewValues(fn.valueCount);
  }

  apply(): IrFunction {
    const blocks = mapArray(this.fn.blocks, (block) => ({ ...block, instrs: this.rewrite(block.instrs) }));
    return { ...this.fn, blocks, valueCount: this.added.valueCount };
  }

  private readonly rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const out: IrInstr[] = [];
    for (const instr of buffer) {
      if (skipsIndexTest(instr)) this.checkIndex(instr, out);
      out.push(mapNestedBuffers(instr, this.rewrite));
      if (instr.result !== null && instr.kind !== "const") this.checkRange(instr, instr.result, out);
    }
    return out;
  };

  /** The index names an element, and was an integer before it became an i32. */
  private checkIndex(access: ElementAccess, out: IrInstr[]): void {
    const { added } = this;
    const { index } = access;
    const def = this.ranges.defs.get(index);
    if (def?.kind === "unary" && def.op === "i32.trunc_sat_f64_s") {
      const whole = added.number({ kind: "unary", op: "f64.convert_i32_s", rand: index }, access, out);
      this.trapUnless("f64.eq", def.rand, whole, access, out);
    }
    const length =
      "buffer" in access
        ? added.constantWord(access.buffer.length, access, out)
        : added.word({ kind: "vec.len", vec: access.vec, integer: true }, access, out);
    this.trapUnless("i32.lt_u", index, length, access, out);
  }

  private checkRange(instr: IrInstr, value: IrValueId, out: IrInstr[]): void {
    const range = this.ranges.rangeOf(value);
    if (!range) return;
    const type = asVal(instr.resultType!)?.kind;
    if (type === "i32") {
      this.checkWord(instr, value, range, out);
      return;
    }
    // A signed remainder is computed as an i64.
    const number =
      type === "i64" ? this.added.number({ kind: "unary", op: "f64.convert_i64_s", rand: value }, instr, out) : value;
    this.checkNumber(instr, number, range, out);
  }

  private checkWord(instr: IrInstr, value: IrValueId, { min, max }: IntegerRange, out: IrInstr[]): void {
    this.trapUnless("i32.ge_s", value, this.added.constantWord(min, instr, out), instr, out);
    this.trapUnless("i32.le_s", value, this.added.constantWord(max, instr, out), instr, out);
  }

  /** A range holds integers without negative zero, whose inverse is -Infinity, but where nothing tells it from 0. */
  private checkNumber(instr: IrInstr, value: IrValueId, { min, max }: IntegerRange, out: IrInstr[]): void {
    const { added } = this;
    const constant = (number: number): IrValueId => added.constantNumber(number, instr, out);
    this.trapUnless("f64.ge", value, constant(min), instr, out);
    this.trapUnless("f64.le", value, constant(max), instr, out);
    const whole = added.number({ kind: "unary", op: "f64.trunc", rand: value }, instr, out);
    this.trapUnless("f64.eq", value, whole, instr, out);
    if (this.ranges.areZerosAlike(instr.result!)) return;
    const inverse = added.number({ kind: "binary", op: "f64.div", lhs: constant(1), rhs: value }, instr, out);
    this.trapUnless("f64.gt", inverse, constant(-Infinity), instr, out);
  }

  private trapUnless(op: IrBinop, lhs: IrValueId, rhs: IrValueId, checked: IrInstr, out: IrInstr[]): void {
    const { site } = checked;
    const cond = this.added.word({ kind: "binary", op, lhs, rhs }, checked, out);
    const trap: IrInstr = { kind: "raw.wasm", ops: [{ op: "unreachable" }], stackDelta: 0, ...NOTHING, site };
    out.push({ kind: "if.stmt", cond, then: [], else: [trap], ...NOTHING, site });
  }
}

/** A number buffer's accesses never test the index, a vector's do not where it is proven. */
function skipsIndexTest(instr: IrInstr): instr is ElementAccess {
  if (instr.kind === "buffer.get" || instr.kind === "buffer.set") return true;
  return (instr.kind === "vec.get" || instr.kind === "vec.set") && instr.inBounds === true;
}
