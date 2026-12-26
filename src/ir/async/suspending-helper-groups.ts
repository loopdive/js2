// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#9474) Which instructions of a suspending body share a derived helper (`async-linear-prepare.ts`). A helper answers
 * at most one value, so a run of instructions is one helper where the rest of the body reads at most one value of it.
 * The run keeps its order, so nothing it does can be observed at another point. A constant is no part of a run: each
 * helper that reads one defines it again.
 *
 * What a run leaves over is {@link fuseInstructions}'s: a value that the frame does not hold moves to its one reader.
 */

import { effectsArePure, effectsOf } from "../analysis/effects.js";
import { useCountsOf } from "../analysis/function-uses.js";
import { frameFieldType, isNativeFrameValue } from "../core/frame-forms.js";
import { collectUses, type IrFunction, type IrInstr, type IrValueId } from "../nodes.js";

/** Instructions one helper runs in order, and the value of theirs that is read after them. */
export interface HelperRun {
  readonly last: IrInstr;
  readonly answer: IrValueId | null;
}

export class HelperGroups {
  /** (#8137) The instructions whose one reader runs them in its own helper. */
  readonly fused = new Set<IrInstr>();
  /** The run each instruction is part of. */
  readonly runs = new Map<IrInstr, HelperRun>();
  /** The constants, and views of one, that only helpers read, so that the plan has no value for them. */
  readonly helperOnly = new Set<IrInstr>();
  /** How often the whole body reads each value. */
  private readonly uses: ReadonlyMap<IrValueId, number>;
  private readonly constants = new Set<IrValueId>();

  /** `ordinary`: whether an instruction neither suspends nor is taken apart by the state graph. */
  constructor(
    fn: IrFunction,
    private readonly ordinary: (instr: IrInstr) => boolean,
  ) {
    this.uses = useCountsOf(fn);
  }

  /** Group the instructions of a buffer that the state graph walks, whose tail reads `tailUses`. */
  buffer(instrs: readonly IrInstr[], tailUses: readonly IrValueId[]): void {
    const inHelper = instrs.map((instr) => !instr.kind.startsWith("slot.") && this.ordinary(instr));
    fuseInstructions(instrs, tailUses, inHelper, this.fused);
    const helperReads = new Map<IrValueId, number>();
    instrs.forEach((instr, index) => {
      if (this.isConstant(instr)) this.constants.add(instr.result!);
      if (inHelper[index]) countUses(collectUses(instr, { deep: true }), helperReads);
    });
    const held = (value: IrValueId): boolean => helperReads.get(value) !== this.uses.get(value);
    for (const instr of instrs) if (this.isConstant(instr) && !held(instr.result!)) this.helperOnly.add(instr);
    for (let end = instrs.length - 1; end >= 0; ) end = this.runEndingAt(instrs, end, inHelper);
  }

  /** Make the longest run that ends at `end`, if it has two instructions; returns the index to go on from. */
  private runEndingAt(instrs: readonly IrInstr[], end: number, inHelper: readonly boolean[]): number {
    if (!inHelper[end] || this.isConstant(instrs[end]!)) return end - 1;
    const members: IrInstr[] = [];
    const reads = new Map<IrValueId, number>();
    let answer: IrValueId | null = null;
    let index = end;
    for (; index >= 0; index--) {
      const instr = instrs[index]!;
      if (instr.kind === "slot.read" || this.isConstant(instr)) continue;
      if (!inHelper[index]) break;
      const { result, resultType } = instr;
      // The readers of a value follow it, so a longer run does not change which of its values are read outside it.
      if (result !== null && reads.get(result) !== this.uses.get(result)) {
        const answers = answer === null && !this.fused.has(instr) && resultType && frameFieldType(resultType);
        if (!answers) break;
        answer = result;
      }
      members.push(instr);
      countUses(collectUses(instr, { deep: true }), reads);
    }
    const run: HelperRun = { last: instrs[end]!, answer };
    if (members.length > 1) for (const member of members) this.runs.set(member, run);
    return Math.min(index, end - 1);
  }

  /** (#8137) A constant or its externref view: each helper can define it again without a value from outside. */
  isConstant(instr: IrInstr): boolean {
    return (
      instr.kind === "const" ||
      instr.kind === "string.const" ||
      (instr.kind === "coerce.to_externref" && this.constants.has(instr.value))
    );
  }
}

function countUses(values: Iterable<IrValueId>, counts: Map<IrValueId, number>): void {
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
}

/**
 * Add to `fused` the instructions of `instrs` (one buffer the state graph walks, whose tail reads `tailUses`) whose
 * value the native frame does not hold as it is and whose one reader runs it in its own helper. The plan reads a
 * `slot.write`'s, a suspension's and a `throw`'s operand itself, and (#8128) the state graph takes a decomposed
 * instruction apart, so none of those is such a reader (`inHelper`).
 *
 * Fusing moves an instruction past those between it and its reader, so each of them must be deferrable: it runs in
 * the reader's helper too (it is fused, a string constant, or (#8348) a reference derived from its frame view), or
 * it has no observable effect (`effectsOf`) and a value the frame holds, so that it keeps its own helper or plan
 * entry and the moved instruction cannot be observed crossing it. A suspension is never pure, so no fused
 * instruction crosses one.
 */
function fuseInstructions(
  instrs: readonly IrInstr[],
  tailUses: readonly IrValueId[],
  inHelper: readonly boolean[],
  fused: Set<IrInstr>,
): void {
  const readers = new Map<IrValueId, number[]>();
  const read = (value: IrValueId, index: number): void => {
    const indices = readers.get(value);
    if (indices) indices.push(index);
    else readers.set(value, [index]);
  };
  instrs.forEach((instr, index) => new Set(collectUses(instr, { deep: true })).forEach((value) => read(value, index)));
  tailUses.forEach((value) => read(value, instrs.length));
  // A slot read emits nothing: the state graph binds its result to the slot's value.
  const deferrable = (instr: IrInstr, index: number): boolean =>
    fused.has(instr) ||
    instr.kind === "slot.read" ||
    (inHelper[index]! &&
      instr.resultType !== null &&
      frameFieldType(instr.resultType) !== undefined &&
      effectsArePure(effectsOf(instr))) ||
    instr.kind === "string.const" ||
    instr.kind === "coerce.from_externref";
  for (let index = instrs.length - 1; index >= 0; index--) {
    const { result, resultType } = instrs[index]!;
    const reading = result === null ? undefined : readers.get(result);
    if (!resultType || isNativeFrameValue(resultType) || reading?.length !== 1) continue;
    const reader = reading[0]!;
    if (!inHelper[reader]) continue;
    let next = index + 1;
    while (next < reader && deferrable(instrs[next]!, next)) next++;
    if (next === reader) fused.add(instrs[index]!);
  }
}
