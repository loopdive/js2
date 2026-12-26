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
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import {
  computingFunctions,
  hasInnerLoop,
  type IndependentPasses,
  independentPassesIn,
} from "../analysis/independent-passes.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import {
  asBlockId,
  asValueId,
  flatMapArray,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrParam,
  type IrValueId,
} from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";
import type { IrDerivedUnitProvenance } from "../identity.js";
import { entryCheck } from "./entry-check.js";
import { SHARED_LOOP_NAMES } from "../../shared/contracts/shared-loop-names.js";
import { I32, NewValues } from "./new-values.js";
import { widenPasses } from "./widen-passes.js";
import { withWordIndexes } from "./word-indexes.js";

type SharedRole = keyof typeof SHARED_LOOP_NAMES;

export interface LoopSharing {
  /** How many IR instructions a loop runs at least to be divided. */
  readonly leastWork: number;
}

/** For threads: waking one that sleeps costs as much as some ten thousand instructions. */
export const THREAD_SHARING: LoopSharing = { leastWork: 200_000 };

export interface SharedLoops {
  readonly functions: readonly IrFunction[];
  /** Of the functions that this pass made, which stand behind the others. */
  readonly added: readonly IrDerivedUnitProvenance[];
}

const NOTHING = { result: null, resultType: null } as const;

/** `clean` folds what the check in front of a loop makes needless in it. */
export function shareLoops(
  functions: readonly IrFunction[],
  { leastWork }: LoopSharing,
  clean: (fn: IrFunction) => IrFunction,
): SharedLoops {
  const computes = computingFunctions(functions);
  const added: IrDerivedUnitProvenance[] = [];
  const made: IrFunction[] = [];
  const rewritten = functions.map((fn) => {
    const question = independentPassesIn(fn, computes);
    return question ? new LoopSharer(fn, question, leastWork, clean, made, added).apply() : fn;
  });
  return { functions: [...rewritten, ...made], added };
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
    private readonly clean: (fn: IrFunction) => IrFunction,
    private readonly made: IrFunction[],
    private readonly added: IrDerivedUnitProvenance[],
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
    const launch: IrInstr[] = [];
    const words = this.values.word({ kind: "unary", op: "i32.trunc_sat_f64_s", rand: count }, loop, launch);
    const captured = passes.values.filter((value) => this.defs.get(value)?.kind !== "const");
    const read = passes.slots.map((slotIndex): IrValueId => {
      const result = this.values.next();
      launch.push({
        kind: "slot.read",
        slotIndex,
        result,
        resultType: this.slotType(slotIndex),
        site,
      });
      return result;
    });
    const target = irUnitFuncRef(this.addFunctions(loop, passes, captured));
    launch.push({
      kind: "call",
      target,
      args: [words, ...captured, ...read],
      ...NOTHING,
      site,
    });
    return [
      ...code,
      {
        kind: "if.stmt",
        cond: holds,
        then: launch,
        else: [ordinary],
        ...NOTHING,
        site,
      },
    ];
  }

  private slotType(slot: number): IrType {
    return irVal(this.fn.slots![slot]!.type);
  }

  /** The function that runs some of the passes, and the one that runs all of them with it, which it answers. */
  private addFunctions(loop: IrInstrForLoop, passes: IndependentPasses, captured: readonly IrValueId[]): IrFunction {
    const ordinal = this.loops++;
    const { site } = loop;
    const values = new NewValues(this.values.valueCount);
    const word = (name: string): IrParam => ({
      value: values.next(),
      type: I32,
      name,
    });
    const [from, to] = [word("from"), word("to")];
    const slots = passes.slots.map(
      (slot): IrParam => ({
        value: values.next(),
        type: this.slotType(slot),
        name: this.fn.slots![slot]!.name,
      }),
    );
    // The values keep their numbers, and so the loop stays as it is.
    const handed = [
      ...captured.map(
        (value): IrParam => ({
          value,
          type: this.types.get(value)!,
          name: "value",
        }),
      ),
      ...slots,
    ];
    const code: IrInstr[] = passes.values.flatMap((value) => {
      const def = this.defs.get(value);
      return def?.kind === "const" ? [def] : [];
    });
    passes.slots.forEach((slotIndex, index) =>
      code.push({
        kind: "slot.write",
        slotIndex,
        value: slots[index]!.value,
        ...NOTHING,
        site,
      }),
    );
    const { before, loop: kernel } = withWordIndexes(loop, passes, this.defs, values);
    code.push(...before);
    const step = values.constantWord(passes.counter.step, loop, code);
    const startOf = (pass: IrValueId): IrValueId => {
      const distance = values.word({ kind: "binary", op: "i32.mul", lhs: pass, rhs: step }, loop, code);
      return values.word({ kind: "binary", op: "i32.add", lhs: kernel.inits![0]!, rhs: distance }, loop, code);
    };
    const inits = [startOf(from.value)];
    const end = startOf(to.value);
    const cond: IrInstr[] = [...kernel.cond];
    const isBefore = { kind: "binary", op: "i32.lt_s", lhs: kernel.params![0]!.result!, rhs: end } as const;
    const condValue = values.word(isBefore, loop, cond);
    code.push({ ...kernel, inits, cond, condValue });
    const share = this.add("loop-share", ordinal, [from, to, ...handed], code, values.valueCount);

    const launched = new NewValues(0);
    const own = [word("passes"), ...handed].map((param): IrParam => ({ ...param, value: launched.next() }));
    const all: IrInstr[] = [];
    const start = launched.constantWord(0, loop, all);
    const args = [start, ...own.map(({ value }) => value)];
    all.push({
      kind: "call",
      target: irUnitFuncRef(share),
      args,
      ...NOTHING,
      site,
    });
    return this.add("loop-launch", ordinal, own, all, launched.valueCount, []);
  }

  private add(
    role: SharedRole,
    ordinal: number,
    params: readonly IrParam[],
    instrs: readonly IrInstr[],
    valueCount: number,
    slots = this.fn.slots,
  ): IrFunction {
    const parentId = this.fn.unitId;
    const unitId = createDerivedIrUnitId({ parentId, role, ordinal });
    this.added.push({ id: unitId, parentId, role, ordinal });
    const body = {
      id: asBlockId(0),
      blockArgs: [],
      blockArgTypes: [],
      instrs,
    } as const;
    const fn = this.clean({
      unitId,
      // Two functions of a program can have one name.
      name: `${this.fn.name}#${this.made.length >> 1}${SHARED_LOOP_NAMES[role]}`,
      params,
      resultTypes: [],
      blocks: [{ ...body, terminator: { kind: "return", values: [] } }],
      exported: false,
      valueCount,
      slots,
    });
    this.made.push(role === "loop-share" ? widenPasses(fn) : fn);
    return fn;
  }
}
