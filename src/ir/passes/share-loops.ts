// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) Gives a loop whose passes are independent a second form that others can run:
 *
 *     if (<worth it, and the memory lies apart>) launch(passes, values);
 *     else for (…) …                                            // the old loop
 *
 *     launch(passes, values) { share(0, passes, values); }
 *     share(from, to, values) { for (<pass `from`>; <before pass `to`>; …) … }
 *
 * The program means the same as before. A host that has several threads puts a function of its own in the place of
 * `launch`, which calls `share` for a part of the passes on each of them.
 */
import {
  computingFunctions,
  hasInnerLoop,
  type IndependentPasses,
  independentPassesIn,
  instructionsIn,
} from "../analysis/independent-passes.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import {
  flatMapArray,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrValueId,
} from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";
import type { IrDerivedUnitProvenance } from "../identity.js";
import type { LoopSharing } from "./contracts/loop-sharing.js";
import { entryCheck } from "./entry-check.js";
import { LoopFunctions, NOTHING } from "./loop-functions.js";
import { NewValues } from "./new-values.js";

export interface SharedLoops {
  readonly functions: readonly IrFunction[];
  /** Of the functions that this pass made, which stand behind the others. */
  readonly added: readonly IrDerivedUnitProvenance[];
}

/** `clean` folds what the check in front of a loop makes needless in it. */
export function shareLoops(
  functions: readonly IrFunction[],
  { leastWork }: LoopSharing,
  clean: (fn: IrFunction) => IrFunction,
): SharedLoops {
  const computes = computingFunctions(functions);
  const made = new LoopFunctions(clean);
  const rewritten = functions.map((fn) => {
    const question = independentPassesIn(fn, computes);
    if (!question) return fn;
    const dividedAt = (loop: IrInstrForLoop): IndependentPasses | undefined => {
      const passes = question(loop);
      return passes && (instructionsIn(passes) ?? leastWork) >= leastWork ? passes : undefined;
    };
    return new LoopSharer(fn, dividedAt, leastWork, made).apply();
  });
  return { functions: [...rewritten, ...made.functions], added: made.added };
}

class LoopSharer {
  private readonly values: NewValues;
  private readonly types: ReadonlyMap<IrValueId, IrType>;
  private readonly defs: IrDefinitions;
  private loops = 0;

  constructor(
    private readonly fn: IrFunction,
    private readonly question: (loop: IrInstrForLoop) => IndependentPasses | undefined,
    private readonly leastWork: number,
    private readonly made: LoopFunctions,
  ) {
    this.values = new NewValues(fn.valueCount);
    this.types = irValueTypes(fn);
    this.defs = definitionsOf(fn);
  }

  apply(): IrFunction {
    const blocks = mapArray(this.fn.blocks, (block) => {
      const instrs = this.rewrite(block.instrs);
      return instrs === block.instrs ? block : { ...block, instrs };
    });
    return blocks === this.fn.blocks ? this.fn : { ...this.fn, blocks, valueCount: this.values.valueCount };
  }

  private readonly rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const passes = instr.kind === "for.loop" ? this.question(instr) : undefined;
      return passes ? this.share(instr as IrInstrForLoop, passes) : mapNestedBuffers(instr, this.rewrite);
    });

  /** Where the outer loop has too few passes to divide, one inside may have enough: that of a batch, say. */
  private readonly rewriteNests = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      if (instr.kind !== "for.loop") return instr;
      const passes = hasInnerLoop(instr) ? this.question(instr) : undefined;
      return passes ? this.replace(instr, passes, instr) : instr;
    });

  private share(loop: IrInstrForLoop, passes: IndependentPasses): readonly IrInstr[] {
    return this.replace(loop, passes, mapNestedBuffers(loop, this.rewriteNests));
  }

  private replace(loop: IrInstrForLoop, passes: IndependentPasses, ordinary: IrInstr): readonly IrInstr[] {
    const { code, holds, passes: count } = entryCheck(loop, passes, this.leastWork, this.values, this.types);
    const { site } = loop;
    const captured = passes.values
      .filter((value) => this.defs.get(value)?.kind !== "const")
      .map((value) => ({ value, type: this.types.get(value)!, name: "value" }));
    const launch: IrInstr[] = [];
    const words = this.values.word({ kind: "unary", op: "i32.trunc_sat_f64_s", rand: count }, loop, launch);
    const read = passes.slots.map((slotIndex): IrValueId => {
      const result = this.values.next();
      const resultType: IrType = irVal(this.fn.slots![slotIndex]!.type);
      launch.push({ kind: "slot.read", slotIndex, result, resultType, site });
      return result;
    });
    const { fn, defs } = this;
    const { valueCount } = this.values;
    const launching = this.made.launchOf({ fn, ordinal: this.loops++, loop, passes, defs, captured, valueCount });
    const args = [words, ...captured.map(({ value }) => value), ...read];
    launch.push({ kind: "call", target: irUnitFuncRef(launching), args, ...NOTHING, site });
    return [...code, { kind: "if.stmt", cond: holds, then: launch, else: [ordinary], ...NOTHING, site }];
  }
}
