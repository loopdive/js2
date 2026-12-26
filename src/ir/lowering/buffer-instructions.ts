// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8886) `buffer.*`: element read and write of a number buffer, its value, and (#9110) a comparison of many elements. */
import { BUFFER_LAYOUTS } from "../core/number-buffers.js";
import type { IrInstrBufferGet, IrInstrBufferMatches, IrInstrBufferSet, IrInstrBufferValue } from "../core/nodes.js";
import type { IrBodyLoweringContext } from "./body-context.js";

export function emitBufferInstr<S>(
  instr: IrInstrBufferGet | IrInstrBufferSet | IrInstrBufferMatches | IrInstrBufferValue,
  { func, resolver, emitter, emitValue }: IrBodyLoweringContext<S>,
  out: S,
): void {
  if (!resolver.resolveNumberBuffer || !emitter.emitBufferGet || !emitter.emitBufferSet || !emitter.emitBufferMatches)
    throw new Error(`ir/lower: the backend lays out no number buffer (${func.name})`);
  const { global, array, value } = resolver.resolveNumberBuffer(instr.buffer);
  if (instr.kind === "buffer.value") {
    emitter.emitGlobalGet(value!, out);
    return;
  }
  const { storage } = BUFFER_LAYOUTS[instr.buffer.element];
  emitter.emitGlobalGet(global, out);
  emitValue(instr.index, out);
  switch (instr.kind) {
    case "buffer.get":
      emitter.emitBufferGet(array, storage === "i8" || storage === "i16", out);
      if (storage === "f32") emitter.emitNumericConversion("f64.promote_f32", out);
      return;
    case "buffer.set":
      emitValue(instr.newValue, out);
      if (storage === "f32") emitter.emitNumericConversion("f32.demote_f64", out);
      emitter.emitBufferSet(array, out);
      return;
    case "buffer.matches":
      emitValue(instr.value, out);
      emitter.emitBufferMatches(array, instr.relation, instr.direction, out);
  }
}
