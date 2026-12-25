// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Walks over instructions and their nested buffers: the values an instruction uses, the values a loop body
 * uses, and whether a buffer branches to a label.
 */
import {
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrWhileLoop,
  type IrLabelId,
  type IrValueId,
  directUses,
  entryUses,
  forEachInstrDeep,
  forEachNestedBuffer,
  regionResults,
} from "../nodes.js";

/**
 * The uses the lowering counts to decide which values get a Wasm local: `entryUses`, except where the emission reads
 * a value more often than the IR names it.
 */
export function collectIrUses(instr: IrInstr): readonly IrValueId[] {
  // The emission pushes the closure twice: as the implicit `__self` argument and as the source of the funcref. It needs
  // a local, or its (possibly side-effecting) subtree would be emitted twice.
  return instr.kind === "closure.call" ? [...directUses(instr), instr.callee] : entryUses(instr);
}

/**
 * #2952 slice 2 — does `body` (deeply) contain a `br.label` with the given
 * label + mode? Used by the loop-lowering arms to decide whether to emit the
 * dedicated continue-target block: labels are unique per function, so the
 * deep scan is exact — a nested loop's own continues carry its own label and
 * never match. Continue-free loops therefore stay byte-identical.
 */
export function bufferHasBrLabel(body: readonly IrInstr[], label: IrLabelId, mode: "break" | "continue"): boolean {
  let found = false;
  for (const instr of body) {
    forEachInstrDeep(instr, (i) => {
      if (i.kind === "br.label" && i.label === label && i.mode === mode) found = true;
    });
    if (found) return true;
  }
  return false;
}

/** The buffer at whose end the next pass of a loop begins. */
function latchBuffer(loop: IrInstrWhileLoop | IrInstrForLoop): readonly IrInstr[] {
  if (loop.kind === "for.loop") return loop.update;
  return loop.postCond ? loop.cond : loop.body;
}

/** The values `instr` reads after the last instruction of one of its buffers, each with that buffer. */
export function bufferEndUses(instr: IrInstr): (readonly [IrValueId, readonly IrInstr[]])[] {
  switch (instr.kind) {
    case "if":
      return [
        [instr.thenValue, instr.then],
        [instr.elseValue, instr.else],
      ];
    case "while.loop":
    case "for.loop":
      return [[instr.condValue, instr.cond], ...(instr.nexts ?? []).map((next) => [next, latchBuffer(instr)] as const)];
    default:
      return [];
  }
}

/**
 * Every value that is used inside the nested buffers of `instr`, at every depth, and at their ends. The use counter
 * records them apart from the uses at the level of `instr`, so that an outer value one of them reads is in a Wasm local
 * before `instr` runs.
 */
export function collectNestedUses(instr: IrInstr): IrValueId[] {
  const uses: IrValueId[] = [];
  forEachNestedBuffer(instr, (buffer) => {
    for (const use of collectBufferUses(buffer)) uses.push(use);
  });
  for (const use of regionResults(instr)) uses.push(use);
  return uses;
}

/** Every value that the instructions of a nested buffer use, at every depth. */
export function collectBufferUses(body: readonly IrInstr[]): IrValueId[] {
  const uses: IrValueId[] = [];
  for (const instr of body) {
    for (const use of collectIrUses(instr)) uses.push(use);
    for (const use of collectNestedUses(instr)) uses.push(use);
  }
  return uses;
}
