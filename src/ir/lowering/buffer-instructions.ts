// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) `buffer.*`: element read and write of a number buffer, its value, (#9110) a comparison of many elements, and
 * (#10016) a write of many.
 */
import type { BackendEmitter } from "../backend/emitter.js";
import { BUFFER_LAYOUTS } from "../core/number-buffers.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrBodyLoweringContext } from "./body-context.js";

const METHODS = [
  "emitBufferGet",
  "emitBufferSet",
  "emitBufferFill",
  "emitBufferCopy",
  "emitBufferMatches",
] as const satisfies readonly (keyof BackendEmitter<unknown>)[];

const hasBuffers = <S>(
  emitter: BackendEmitter<S>,
): emitter is BackendEmitter<S> & Required<Pick<BackendEmitter<S>, (typeof METHODS)[number]>> =>
  METHODS.every((method) => emitter[method] !== undefined);

export function emitBufferInstr<S>(
  instr: Extract<IrInstr, { kind: `buffer.${string}` }>,
  { func, resolver, emitter, emitValue }: IrBodyLoweringContext<S>,
  out: S,
): void {
  if (!resolver.resolveNumberBuffer || !hasBuffers(emitter))
    throw new Error(`ir/lower: the backend lays out no number buffer (${func.name})`);
  const { global, array, value } = resolver.resolveNumberBuffer(instr.buffer);
  if (instr.kind === "buffer.value") {
    emitter.emitGlobalGet(value!, out);
    return;
  }
  const { storage } = BUFFER_LAYOUTS[instr.buffer.element];
  const emitStored = (stored: IrValueId): void => {
    emitValue(stored, out);
    if (storage === "f32") emitter.emitNumericConversion("f32.demote_f64", out);
  };
  emitter.emitGlobalGet(global, out);
  emitValue(instr.index, out);
  switch (instr.kind) {
    case "buffer.get":
      emitter.emitBufferGet(array, storage === "i8" || storage === "i16", out);
      if (storage === "f32") emitter.emitNumericConversion("f64.promote_f32", out);
      return;
    case "buffer.set":
      emitStored(instr.newValue);
      emitter.emitBufferSet(array, out);
      return;
    case "buffer.fill":
      emitStored(instr.value);
      emitValue(instr.count, out);
      emitter.emitBufferFill(array, out);
      return;
    case "buffer.copy": {
      const source = resolver.resolveNumberBuffer(instr.source);
      emitter.emitGlobalGet(source.global, out);
      emitValue(instr.sourceIndex, out);
      emitValue(instr.count, out);
      emitter.emitBufferCopy(array, source.array, out);
      return;
    }
    case "buffer.matches":
      emitValue(instr.value, out);
      emitter.emitBufferMatches(array, instr.relation, instr.direction, out);
  }
}
