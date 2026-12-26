// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which kinds of number the operators take and give, for the type rules of the verifier. */
import { machineOperator } from "../core/machine-operators.js";
import type { IrBinop, IrUnop } from "../core/nodes.js";
import type { ValType } from "../../wasm/model/instructions.js";

/** The Wasm scalar kind an `IrBinop` produces, or null if not a fixed scalar. */
export function binopResultKind(op: IrBinop): ValType["kind"] | null {
  const machine = machineOperator(op);
  if (machine) return machine.result;
  // f64 arithmetic → f64; every comparison / logical / i32 op → i32.
  switch (op) {
    case "f64.add":
    case "f64.sub":
    case "f64.mul":
    case "f64.div":
    case "f64.copysign":
      return "f64";
    case "f64x2.add":
    case "f64x2.sub":
    case "f64x2.mul":
    case "f64x2.div":
      return "v128";
    // js.bit* result is f64 by default but may be narrowed to i32 (Stage 3) —
    // both are valid, so it has no single fixed result kind. Return null to
    // skip result-kind validation for these (operand rule still applies).
    case "js.bitand":
    case "js.bitor":
    case "js.bitxor":
    case "js.shl":
    case "js.shr_s":
    case "js.shr_u":
      return null;
    // (#3758) native i32 arithmetic — genuine i32 values (not bool), but the
    // `ValType.kind` is still "i32" like every other i32-domain binop below.
    case "i32.add":
    case "i32.sub":
    case "i32.mul":
    case "i32.div_s":
      return "i32";
    case "i64.add":
    case "i64.rem_s":
      return "i64";
    default:
      // All remaining binops are comparisons / i32 logical → i32 (bool).
      return "i32";
  }
}

/**
 * Expected operand `ValType.kind`s for an `IrBinop`, or null if the op accepts
 * mixed/!either domains (js.bit* takes i32 OR f64 per the lowerer's Stage-3
 * fast path, so we don't constrain it).
 */
export function binopOperandKind(op: IrBinop): ValType["kind"] | null {
  const machine = machineOperator(op);
  if (machine) return machine.operands;
  if (op.startsWith("f64.")) return "f64";
  if (op.startsWith("i32.")) return "i32";
  if (op.startsWith("i64.")) return "i64";
  // js.bit* — operands may be i32 or f64; no single required kind.
  return null;
}

/** The Wasm scalar kind an `IrUnop` produces, or null if not a fixed scalar. */
export function unopResultKind(op: IrUnop): ValType["kind"] | null {
  const machine = machineOperator(op);
  if (machine) return machine.result;
  switch (op) {
    case "f64.neg":
    case "f64.reinterpret_i64":
    // (#3168) boolean → f64 ToNumber for unary `+`/`-`.
    case "f64.convert_i32_s":
    case "f64.convert_i64_s":
      return "f64";
    case "i32.eqz":
    case "ref.is_null":
      return "i32";
    case "f64x2.splat":
    case "f64x2.neg":
    case "f64x2.abs":
    case "f64x2.sqrt":
      return "v128";
    case "i32.trunc_sat_f64_s":
      return "i32";
    case "i32.wrap_i64":
      return "i32";
    case "i64.trunc_f64_s":
    case "i64.extend_i32_s":
    case "i64.extend_i32_u":
      return "i64";
    default:
      return op === "i64.reinterpret_f64" ? "i64" : null;
  }
}

/** Expected operand kind for an `IrUnop`, or null if unconstrained. */
export function unopOperandKind(op: IrUnop): ValType["kind"] | null {
  const machine = machineOperator(op);
  if (machine) return machine.operands;
  switch (op) {
    case "f64x2.neg":
    case "f64x2.abs":
    case "f64x2.sqrt":
      return "v128";
    case "f64.neg":
    case "f64x2.splat":
    case "i32.trunc_sat_f64_s":
    case "i64.trunc_f64_s":
      return "f64";
    case "f64.reinterpret_i64":
      return "i64";
    case "i32.eqz":
    // (#3168) the boolean-ToNumber conversion consumes the i32 0/1.
    case "f64.convert_i32_s":
    case "i64.extend_i32_s":
    case "i64.extend_i32_u":
      return "i32";
    case "f64.convert_i64_s":
    case "i32.wrap_i64":
      return "i64";
    // ref.is_null takes a ref/externref/funcref — not a fixed scalar; skip.
    default:
      return op === "i64.reinterpret_f64" ? "f64" : null;
  }
}
