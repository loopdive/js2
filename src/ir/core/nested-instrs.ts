// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What an instruction runs of its own: the buffers of a loop, an `if` or a `try`, and all that is in them. */
import { bufferFields, type BufferValue, isBufferList } from "./instruction-fields.js";
import type { IrInstr } from "./nodes.js";

type InstrBuffer = readonly IrInstr[];
const NO_BUFFERS: readonly InstrBuffer[] = [];

/**
 * The nested `IrInstr[]` buffers carried directly by `instr` (NOT recursively — see `forEachInstrDeep` for the deep
 * walk).
 *
 * Buffer order is the lowering/evaluation order (cond before body before
 * update; then before else; body/catch/finally) so callers that care about
 * order (def registration) get it for free.
 */
export function nestedBuffers(instr: IrInstr): readonly InstrBuffer[] {
  const names = bufferFields(instr.kind);
  // Most instructions hold no buffer, and every pass walks this way.
  if (names.length === 0) return NO_BUFFERS;
  const buffers: InstrBuffer[] = [];
  for (const name of names) {
    const field = (instr as unknown as Record<string, BufferValue | undefined>)[name];
    if (field === undefined) continue;
    if (isBufferList(name, field)) buffers.push(...field);
    else buffers.push("body" in field ? field.body : field);
  }
  return buffers;
}

/** What is nested in an instruction, for every walk after the first (#9583). */
const NESTED = new WeakMap<IrInstr, readonly IrInstr[]>();

/** Every instruction within the buffers of `instr`, at any depth, each before what is nested in it. */
export function nestedInstrs(instr: IrInstr): readonly IrInstr[] {
  const known = NESTED.get(instr);
  if (known) return known;
  const nested: IrInstr[] = [];
  const collect = (outer: IrInstr): void => {
    for (const buffer of nestedBuffers(outer))
      for (const inner of buffer) {
        nested.push(inner);
        collect(inner);
      }
  };
  collect(instr);
  NESTED.set(instr, nested);
  return nested;
}
