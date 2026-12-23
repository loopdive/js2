// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `call`: a call to a resolved function reference.
 */
import { emitResolvedCall } from "./resolved-call.js";
import type { IrInstr } from "../nodes.js";
import { parseIrDateSnapshotGetter } from "../date-runtime.js";
import type { IrBodyLoweringContext } from "./body-context.js";

export function emitCallInstr<S>(
  instr: Extract<IrInstr, { kind: "call" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const { func, resolver, emitter, emitValue, requireInstrSink, ensureDateSnapshotScratch } = ctx;

  const dateGetter =
    instr.target.binding.kind === "intrinsic" ? parseIrDateSnapshotGetter(instr.target.binding.symbol) : undefined;
  if (dateGetter !== undefined) {
    if (instr.args.length !== 1) {
      throw new Error(`ir/lower: ${dateGetter} snapshot getter expects one timestamp (${func.name})`);
    }
    emitValue(instr.args[0]!, out);
    const wasmOut = requireInstrSink(out);
    const scratch = ensureDateSnapshotScratch();
    const civilIdx = resolver.resolveFunc(instr.target);
    wasmOut.push(
      { op: "i64.trunc_sat_f64_s" },
      { op: "local.set", index: scratch.timestamp },
      { op: "local.get", index: scratch.timestamp },
      { op: "i64.const", value: 0n },
      { op: "i64.ge_s" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i64" } },
        then: [
          { op: "local.get", index: scratch.timestamp },
          { op: "i64.const", value: 86400000n },
          { op: "i64.div_s" },
        ],
        else: [
          { op: "local.get", index: scratch.timestamp },
          { op: "i64.const", value: 86399999n },
          { op: "i64.sub" },
          { op: "i64.const", value: 86400000n },
          { op: "i64.div_s" },
        ],
      },
      { op: "call", funcIdx: civilIdx },
      { op: "local.tee", index: scratch.packed },
      { op: "i64.const", value: 10000n },
      { op: "i64.div_s" },
      { op: "local.get", index: scratch.packed },
      { op: "i64.const", value: 10000n },
      { op: "i64.rem_s" },
      { op: "i64.const", value: 0n },
      { op: "i64.ne" },
      { op: "local.get", index: scratch.packed },
      { op: "i64.const", value: 0n },
      { op: "i64.lt_s" },
      { op: "i32.and" },
      { op: "i64.extend_i32_s" },
      { op: "i64.sub" },
    );
    if (dateGetter === "getFullYear") {
      wasmOut.push({ op: "f64.convert_i64_s" });
      return;
    }
    wasmOut.push(
      { op: "local.set", index: scratch.year },
      { op: "local.get", index: scratch.packed },
      { op: "local.get", index: scratch.year },
      { op: "i64.const", value: 10000n },
      { op: "i64.mul" },
      { op: "i64.sub" },
      { op: "i64.const", value: 100n },
      { op: dateGetter === "getDate" ? "i64.rem_s" : "i64.div_s" },
    );
    if (dateGetter === "getMonth") {
      wasmOut.push({ op: "i64.const", value: 1n }, { op: "i64.sub" });
    }
    wasmOut.push({ op: "f64.convert_i64_s" });
    return;
  }
  emitResolvedCall(instr, out, emitter, resolver, emitValue, func.name);
}
