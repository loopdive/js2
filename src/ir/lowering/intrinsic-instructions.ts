// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `intrinsic`: a prepared intrinsic, emitted as one backend operation or as a composite that needs scratch locals.
 */
import type { BackendEmitter } from "../backend/emitter.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import { emitWasmInt32Coercion, emitWasmMathClz32, emitWasmMathImul } from "../backend/wasm-int32-coercion.js";
import { emitWasmMathMinMax } from "../backend/wasm-math-minmax.js";
import type { IrInstr, IrInstrIntrinsic, IrIntrinsicBackendComposite, IrValueId } from "../nodes.js";
import { IrInvariantError } from "../outcomes.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import type { IrBodyLoweringContext } from "./body-context.js";

function emitPreparedIntrinsic<S>(
  instr: IrInstrIntrinsic,
  out: S,
  emitter: BackendEmitter<S>,
  resolver: IrLowerResolver,
  emitValue: (value: IrValueId, out: S) => void,
  emitComposite: (operation: IrIntrinsicBackendComposite, out: S) => void,
  funcName: string,
): void {
  for (const arg of instr.args) emitValue(arg, out);
  if (!instr.provider) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "lower",
      `ir/lower: semantic intrinsic ${instr.id} has no frozen provider (${funcName})`,
    );
  }
  if (instr.provider.kind === "backend-op") {
    emitter.emitUnary(instr.provider.opcode, out);
    return;
  }
  if (instr.provider.kind === "backend-sequence") {
    switch (instr.provider.sequence) {
      case "f64.fround":
        emitter.emitNumericConversion("f32.demote_f64", out);
        emitter.emitNumericConversion("f64.promote_f32", out);
        return;
    }
    const sequence: never = instr.provider.sequence;
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "lower",
      `ir/lower: semantic intrinsic ${instr.id} has unsupported backend sequence ${String(sequence)} (${funcName})`,
    );
  }
  if (instr.provider.kind === "backend-composite") {
    emitComposite(instr.provider.operation, out);
    return;
  }
  const handle = resolver.resolveFunc(instr.provider.target);
  if (instr.id === "js.value.to_boolean" && resolver.truthProfileUnit !== undefined && Array.isArray(out))
    (out as LoweredInstr[]).push({
      op: "call",
      funcIdx: handle,
      truthProfile: { unitId: resolver.truthProfileUnit, value: instr.args[0]! },
    });
  else emitter.emitCall(handle, out);
}

export function emitIntrinsicInstr<S>(
  instr: Extract<IrInstr, { kind: "intrinsic" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const {
    func,
    resolver,
    emitter,
    emitValue,
    ensureJsBitwiseRhsI32,
    ensureJsBitwiseI64Scratch,
    ensureMathMinMaxScratch,
  } = ctx;

  emitPreparedIntrinsic(
    instr,
    out,
    emitter,
    resolver,
    emitValue,
    (operation, compositeOut) => {
      if (!Array.isArray(compositeOut)) {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "lower",
          `ir/lower: backend ${emitter.backend} cannot emit composite ${operation} (${func.name})`,
        );
      }
      switch (operation) {
        case "math.clz32":
          emitWasmMathClz32(compositeOut as LoweredInstr[], ensureJsBitwiseI64Scratch());
          return;
        case "math.imul":
          emitWasmMathImul(compositeOut as LoweredInstr[], ensureJsBitwiseI64Scratch(), ensureJsBitwiseRhsI32());
          return;
        case "math.max":
        case "math.min":
          emitWasmMathMinMax(
            compositeOut as LoweredInstr[],
            ensureMathMinMaxScratch(),
            operation === "math.max" ? "f64.max" : "f64.min",
          );
          return;
        case "to-uint32":
          emitWasmInt32Coercion(compositeOut as LoweredInstr[], ensureJsBitwiseI64Scratch());
          return;
      }
      const exhaustive: never = operation;
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "lower",
        `ir/lower: unsupported backend composite ${String(exhaustive)} (${func.name})`,
      );
    },
    func.name,
  );
}
