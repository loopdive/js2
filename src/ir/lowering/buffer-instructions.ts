// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8886) `buffer.*`: element read and write of a number buffer, and its value. */
import { BUFFER_LAYOUTS } from "../core/number-buffers.js";
import type { IrInstrBufferGet, IrInstrBufferSet, IrInstrBufferValue } from "../core/nodes.js";
import type { IrBodyLoweringContext } from "./body-context.js";

export function emitBufferInstr<S>(
  instr: IrInstrBufferGet | IrInstrBufferSet | IrInstrBufferValue,
  { func, resolver, emitter, emitValue }: IrBodyLoweringContext<S>,
  out: S,
): void {
  if (!resolver.resolveNumberBuffer || !emitter.emitBufferGet || !emitter.emitBufferSet)
    throw new Error(`ir/lower: the backend lays out no number buffer (${func.name})`);
  const { global, array, value } = resolver.resolveNumberBuffer(instr.buffer);
  if (instr.kind === "buffer.value") {
    emitter.emitGlobalGet(value!, out);
    return;
  }
  const { storage } = BUFFER_LAYOUTS[instr.buffer.element];
  emitter.emitGlobalGet(global, out);
  emitValue(instr.index, out);
  if (instr.kind === "buffer.get") {
    emitter.emitBufferGet(array, storage === "i8" || storage === "i16", out);
    if (storage === "f32") emitter.emitNumericConversion("f64.promote_f32", out);
    return;
  }
  emitValue(instr.newValue, out);
  if (storage === "f32") emitter.emitNumericConversion("f32.demote_f64", out);
  emitter.emitBufferSet(array, out);
}
