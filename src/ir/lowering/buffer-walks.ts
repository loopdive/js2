// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Walks over instructions and their nested buffers: the values an instruction uses, the values a loop body
 * uses, and whether a buffer branches to a label.
 */
import {
  type IrInstr,
  type IrLabelId,
  type IrValueId,
  directUses,
  forEachInstrDeep,
  forEachNestedBuffer,
} from "../nodes.js";

/**
 * The uses the lowering counts to decide which values get a Wasm local: `directUses`, except where the emission reads
 * a value at another place or more often than the IR names it.
 */
export function collectIrUses(instr: IrInstr): readonly IrValueId[] {
  switch (instr.kind) {
    // The arm results and a loop's condition are emission-internal; `collectForOfBodyUses` surfaces them.
    case "if":
      return [instr.cond];
    case "while.loop":
    case "for.loop":
      return [];
    // The emission pushes the closure twice: as the implicit `__self` argument and as the source of the funcref. It
    // needs a local, or its (possibly side-effecting) subtree would be emitted twice.
    case "closure.call":
      return [...directUses(instr), instr.callee];
    default:
      return directUses(instr);
  }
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

/**
 * Slice 6 (#1169e): walk a `forof.vec` body recursively and collect every
 * SSA value referenced. Used by the cross-block use counter to ensure
 * outer-scope values used inside the loop body are materialised in Wasm
 * locals before the loop starts.
 */
export function collectForOfBodyUses(body: readonly IrInstr[]): IrValueId[] {
  const uses: IrValueId[] = [];
  for (const instr of body) {
    // Direct operands first. `collectIrUses` keeps the lowering-specific
    // semantics (the intentional `closure.call` callee double-count for
    // Wasm-local materialisation), so it is NOT replaced by the shared
    // `directUses`.
    for (const u of collectIrUses(instr)) uses.push(u);
    // Recurse into every nested buffer via the single shared authority
    // (#1922 — was five hand-rolled per-kind walkers). Buffer order matches
    // the previous code (loop cond→body→update; if then→else; try
    // body→catch→finally; for-of body).
    forEachNestedBuffer(instr, (buffer) => {
      for (const u of collectForOfBodyUses(buffer)) uses.push(u);
    });
    // `collectIrUses` deliberately omits the loop condValue and the if
    // arm-result values (they are emission-internal, surfaced only here so
    // the cross-block use counter materialises outer SSA values referenced
    // by a loop's condition or an if arm). Push them after the buffer walk,
    // preserving the original ordering.
    if (instr.kind === "while.loop" || instr.kind === "for.loop") {
      uses.push(instr.condValue);
    } else if (instr.kind === "if") {
      uses.push(instr.thenValue);
      uses.push(instr.elseValue);
    }
  }
  return uses;
}
