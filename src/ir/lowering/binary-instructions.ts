// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `binary`: arithmetic, comparison and the JS bitwise operators, whose f64 operands pass through ToInt32 first.
 */
import type { BackendEmitter, BackendI32BitwiseOp } from "../backend/emitter.js";
import { emitWasmInt32Coercion, type WasmInt32CoercionScratch } from "../backend/wasm-int32-coercion.js";
import { type IrInstr, asVal } from "../nodes.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import type { IrBodyLoweringContext } from "./body-context.js";

/**
 * #1126 Stage 3 — map a JS-bitwise IrBinop tag to its native Wasm i32 op.
 * Pure helper; used by both the fast path (both i32) and the legacy
 * scratch-dance path (both f64) of `emitBinaryInstr`. Centralising
 * the mapping keeps the two paths in lock-step on `>>>` vs `>>` (signed
 * vs unsigned) signedness.
 */
function jsBitwiseToI32(
  op: "js.bitand" | "js.bitor" | "js.bitxor" | "js.shl" | "js.shr_s" | "js.shr_u",
): BackendI32BitwiseOp {
  switch (op) {
    case "js.bitand":
      return "i32.and";
    case "js.bitor":
      return "i32.or";
    case "js.bitxor":
      return "i32.xor";
    case "js.shl":
      return "i32.shl";
    case "js.shr_s":
      return "i32.shr_s";
    case "js.shr_u":
      return "i32.shr_u";
  }
}

/**
 * Slice 11 (#1169n) — emit JS ToInt32 for the f64 currently on top of
 * the value stack. After this runs, the stack holds an i32 whose bit
 * pattern matches what `(value | 0)` would produce in JS — including
 * NaN→0, Infinity→0, and modulo-2^32 wrap for out-of-range inputs.
 *
 * This mirrors the legacy `emitToInt32` helper in
 * `src/codegen/binary-ops.ts:1973`. It needs a single f64 scratch
 * local (passed in `tmpLocalIdx`) to duplicate the truncated value
 * for the modulo-2^32 reduction step.
 *
 * Sequence:
 *   - f64.trunc                  ; truncate fractional part toward zero
 *   - local.tee tmp; local.get tmp
 *                                ; duplicate the trunc'd value
 *   - f64.const 2^32; f64.div; f64.floor; f64.const 2^32; f64.mul; f64.sub
 *                                ; reduce modulo 2^32 → range [0, 2^32)
 *   - i32.trunc_sat_f64_u        ; bit pattern of int32 result
 *
 * NaN handling: trunc(NaN)=NaN, NaN/x=NaN, floor(NaN)=NaN, NaN*x=NaN,
 * x-NaN=NaN, trunc_sat_f64_u(NaN)=0. So NaN→0 falls out naturally
 * without a branch.
 */
// #3499: generic over the sink `S` and expressed only through typed scalar
// emitter primitives. WasmGC/linear still receive the byte-identical Instr
// stream, while non-Wasm sinks can represent the same composite semantics
// without observing raw Wasm instructions. Bytecode legality continues to
// reject the js.bitwise family before any of these primitives are called.
//
// (#3739) `S = Instr[]` (WasmGC and linear both use this sink type — see
// `linear-emitter.ts`'s own comment on `emitBinary` for the shared-sink
// rationale) takes a FAST bit-manipulation path instead: a handwritten-Wasm
// bisection found the float-based algorithm below (f64.div/f64.floor/f64.mul)
// never gets tiered up by V8 in a tight loop — stuck at baseline-interpreter
// speed indefinitely, ~12x slower than an equivalent pure-f64 loop with no
// floor at all. The bit-manipulation version (decompose the f64's IEEE-754
// sign/exponent/significand and shift directly) avoids f64.floor entirely;
// see `emitToInt32` in `src/codegen/binary-ops.ts` for the byte-identical
// algorithm with full derivation comments (kept here without re-deriving to
// avoid drift — the two are intentionally the same instruction sequence).
// Non-Instr[] sinks (Porffor) keep the portable float-based algorithm: Porffor
// doesn't model i64 bit-cast/shift ops in its expression tree, and extending
// it to do so is out of scope here (see plan/issues/3739 for the follow-up).
function emitJsToInt32<S>(
  emitter: BackendEmitter<S>,
  out: S,
  tmpLocalIdx: number,
  allocI64Scratch: () => WasmInt32CoercionScratch,
): void {
  if (Array.isArray(out)) {
    const wasmOut = out as LoweredInstr[];
    emitWasmInt32Coercion(wasmOut, allocI64Scratch());
    return;
  }
  // Stack: [f64]
  emitter.emitUnary("f64.trunc", out);
  // Stack: [f64_trunc]
  emitter.emitLocalTee(tmpLocalIdx, out);
  emitter.emitLocalGet(tmpLocalIdx, out);
  // Stack: [f64_trunc, f64_trunc]
  emitter.emitScalarConst("f64", 4294967296, out);
  emitter.emitBinary("f64.div", out);
  emitter.emitUnary("f64.floor", out);
  emitter.emitScalarConst("f64", 4294967296, out);
  emitter.emitBinary("f64.mul", out);
  emitter.emitBinary("f64.sub", out);
  // Stack: [f64_in_range]
  emitter.emitNumericConversion("i32.trunc_sat_f64_u", out);
  // Stack: [i32]
}

export function emitBinaryInstr<S>(
  instr: Extract<IrInstr, { kind: "binary" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const {
    emitter,
    emitValue,
    coerceToF64ForBitwise,
    tryTypeOf,
    tryConstOf,
    ensureJsBitwiseTmp,
    ensureJsBitwiseScratch,
    ensureJsBitwiseI64Scratch,
  } = ctx;

  const isJsBitwise =
    instr.op === "js.bitand" ||
    instr.op === "js.bitor" ||
    instr.op === "js.bitxor" ||
    instr.op === "js.shl" ||
    instr.op === "js.shr_s" ||
    instr.op === "js.shr_u";

  // #1126 Stage 3 — peek at operand IrTypes BEFORE emitting them so
  // we can pick the cheapest lowering shape. The four cases:
  //   • both i32           → native i32.* op, skip the scratch dance
  //   • lhs i32 / rhs f64  → ToInt32 only on rhs
  //   • lhs f64 / rhs i32  → ToInt32 only on lhs
  //   • both f64           → existing scratch dance (legacy path)
  // Result type of `js.bit*` is f64 by IR contract; we tail with
  // `f64.convert_i32_*` to honour it. When the IR result type was
  // narrowed to i32 by Stage 3 from-ast (chained bitwise ops), we
  // also skip the convert-back so the chain stays in i32.
  //
  // Any value already typed as i32 in IR has gone through one of:
  //   - a JS bitwise op (which produces a ToInt32-equivalent result),
  //   - a comparison / bool source (0 or 1, trivially in [-2^31,2^31)),
  //   - or a const i32. All inhabit the JS-ToInt32 image already, so
  //   skipping the redundant ToInt32 is semantically a no-op.
  const lhsIrTy = isJsBitwise ? tryTypeOf(instr.lhs) : null;
  const rhsIrTy = isJsBitwise ? tryTypeOf(instr.rhs) : null;
  const lhsIsI32 = lhsIrTy ? asVal(lhsIrTy)?.kind === "i32" : false;
  const rhsIsI32 = rhsIrTy ? asVal(rhsIrTy)?.kind === "i32" : false;
  const resultIsI32 = isJsBitwise && instr.resultType ? asVal(instr.resultType)?.kind === "i32" : false;

  if (isJsBitwise && lhsIsI32 && rhsIsI32) {
    // FAST PATH — both operands already in JS-ToInt32-equivalent i32
    // domain. No ToInt32 needed; emit native i32.* directly.
    emitValue(instr.lhs, out);
    emitValue(instr.rhs, out);
    emitter.emitI32Bitwise(jsBitwiseToI32(instr.op), out);
    if (!resultIsI32) {
      // Convert i32 → f64 to honour the legacy js.bit* result-type
      // contract. `>>>` is unsigned, others signed.
      if (instr.op === "js.shr_u") {
        emitter.emitNumericConversion("f64.convert_i32_u", out);
      } else {
        emitter.emitNumericConversion("f64.convert_i32_s", out);
      }
    }
    return;
  }

  if (isJsBitwise && (instr.op === "js.bitor" || instr.op === "js.bitxor") && tryConstOf(instr.rhs) === 0) {
    // #3733 — `x | 0` / `x ^ 0`: OR/XOR with 0 is the identity on the
    // ToInt32 bit pattern, so the whole rhs sub-expression — including
    // its `emitJsToInt32` float round-trip, since an untyped `number`
    // literal like this `0` lowers as f64, not i32 — is dead work.
    // `x | 0` is the single most common "coerce to int32" idiom in JS
    // (e.g. `s = (s + i) | 0`); the legacy AST-direct codegen in
    // binary-ops.ts already special-cases it, but the IR lowerer
    // never did, so any function compiled through IR paid the full
    // double-ToInt32 cost for it (landing-page `loop.ts` benchmark).
    emitValue(instr.lhs, out);
    if (!lhsIsI32) {
      coerceToF64ForBitwise(instr.lhs, out);
      emitJsToInt32(emitter, out, ensureJsBitwiseTmp(), ensureJsBitwiseI64Scratch);
    }
    if (!resultIsI32) {
      emitter.emitNumericConversion("f64.convert_i32_s", out);
    }
    return;
  }

  emitValue(instr.lhs, out);
  // #1303 — defensive coercion only for JS bitwise ops, where the
  // lowering's first instruction (`f64.trunc` inside `emitJsToInt32`)
  // requires f64 on stack. Other binary ops (`f64.add`, `i32.eq`)
  // are not affected and must NOT be coerced (would break i32
  // boolean ops). See `coerceToF64ForBitwise` doc + #1305.
  // #1126 Stage 3 — skip the coercion when the operand is already
  // i32-typed (we'll skip its emitJsToInt32 step below too).
  if (isJsBitwise && !lhsIsI32) coerceToF64ForBitwise(instr.lhs, out);
  emitValue(instr.rhs, out);
  if (isJsBitwise && !rhsIsI32) coerceToF64ForBitwise(instr.rhs, out);
  // Slice 11 (#1169n) — JS bitwise composite ops. Each pops two
  // f64 from the stack, applies JS ToInt32 to each, runs the i32
  // op, and converts back to f64. We use a per-function scratch
  // f64 local to stash the right operand while we ToInt32 the
  // left (Wasm has no general "swap" op).
  //
  // #1126 Stage 3 — when one operand is already i32-typed, the
  // scratch-rhs slot is widened to an i32 local; ToInt32 is also
  // skipped on that operand. This keeps mixed i32/f64 lowering
  // correct (the f64 side still gets its ToInt32; the i32 side
  // passes through directly).
  if (isJsBitwise) {
    const { rhs: rhsSlot, tmp: tmpSlot } = ensureJsBitwiseScratch(rhsIsI32);
    // Stack: [lhs, rhs]
    emitter.emitLocalSet(rhsSlot, out);
    // Stack: [lhs]; rhsSlot holds rhs.
    if (!lhsIsI32) emitJsToInt32(emitter, out, tmpSlot, ensureJsBitwiseI64Scratch);
    // Stack: [lhs_i32]
    emitter.emitLocalGet(rhsSlot, out);
    // Stack: [lhs_i32, rhs]
    if (!rhsIsI32) emitJsToInt32(emitter, out, tmpSlot, ensureJsBitwiseI64Scratch);
    // Stack: [lhs_i32, rhs_i32]
    emitter.emitI32Bitwise(jsBitwiseToI32(instr.op), out);
    // `>>>` returns a Uint32; everything else is Int32. Convert
    // back to f64 with the matching signedness — UNLESS the IR
    // result type was already narrowed to i32 by Stage 3.
    if (!resultIsI32) {
      if (instr.op === "js.shr_u") {
        emitter.emitNumericConversion("f64.convert_i32_u", out);
      } else {
        emitter.emitNumericConversion("f64.convert_i32_s", out);
      }
    }
    return;
  }
  emitter.emitBinary(instr.op, out);
}
