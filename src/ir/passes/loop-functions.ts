// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8599) The two functions of a divided loop: one runs some of its passes, and one runs all of them with it. */
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import { SHARED_LOOP_NAMES } from "../../shared/contracts/shared-loop-names.js";
import type { IndependentPasses } from "../analysis/independent-passes.js";
import type { IrDefinitions } from "../analysis/value-ranges.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import {
  asBlockId,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrParam,
  type IrValueId,
} from "../core/nodes.js";
import { irVal } from "../core/types.js";
import type { IrDerivedUnitProvenance } from "../identity.js";
import { I32, NewValues } from "./new-values.js";
import { widenPasses } from "./widen-passes.js";
import { withWordIndexes } from "./word-indexes.js";

export const NOTHING = { result: null, resultType: null } as const;

export interface DividedLoop {
  readonly fn: IrFunction;
  /** Which one of `fn` it is. */
  readonly ordinal: number;
  readonly loop: IrInstrForLoop;
  readonly passes: IndependentPasses;
  readonly defs: IrDefinitions;
  /** What it reads from in front of it. The values keep their numbers, and so the loop stays as it is. */
  readonly captured: readonly IrParam[];
  /** No value of `fn` has this number, or a greater one. */
  readonly valueCount: number;
}

export class LoopFunctions {
  readonly functions: IrFunction[] = [];
  readonly added: IrDerivedUnitProvenance[] = [];
  private pairs = 0;

  constructor(private readonly clean: (fn: IrFunction) => IrFunction) {}

  /** The function that runs all passes. Its parameters are their number, `captured` and the slots that the loop reads. */
  launchOf(divided: DividedLoop): IrFunction {
    const { fn, loop, passes, captured } = divided;
    const values = new NewValues(divided.valueCount);
    const slots = passes.slots.map((slot): IrParam => {
      const { name, type } = fn.slots![slot]!;
      return { value: values.next(), type: irVal(type), name };
    });
    const handed = [...captured, ...slots];
    const pair = this.pairs++;
    const share = this.addShare(divided, handed, slots, values, pair);

    const own = new NewValues(0);
    const params = [wordParam("passes", own), ...handed.map((param): IrParam => ({ ...param, value: own.next() }))];
    const code: IrInstr[] = [];
    const args = [own.constantWord(0, loop, code), ...params.map(({ value }) => value)];
    code.push({ kind: "call", target: irUnitFuncRef(share), args, ...NOTHING, site: loop.site });
    const launch = this.clean(functionOf(divided, "loop-launch", pair, params, code, own.valueCount));
    return this.add(launch, divided, "loop-launch");
  }

  /** `share(from, to, …)` runs the passes from `from` on that are before `to`. */
  private addShare(
    divided: DividedLoop,
    handed: readonly IrParam[],
    slots: readonly IrParam[],
    values: NewValues,
    pair: number,
  ): IrFunction {
    const { loop, passes, defs } = divided;
    const [from, to] = [wordParam("from", values), wordParam("to", values)];
    const constants = passes.values.map((value) => defs.get(value)).filter((def) => def?.kind === "const");
    const code: IrInstr[] = [...(constants as readonly IrInstr[])];
    passes.slots.forEach((slotIndex, index) =>
      code.push({ kind: "slot.write", slotIndex, value: slots[index]!.value, ...NOTHING, site: loop.site }),
    );
    const { before, loop: kernel } = withWordIndexes(loop, passes, defs, values);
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
    const params = [from, to, ...handed];
    const share = this.clean(functionOf(divided, "loop-share", pair, params, code, values.valueCount));
    return this.add(widenPasses(share), divided, "loop-share");
  }

  private add(made: IrFunction, { fn, ordinal }: DividedLoop, role: SharedRole): IrFunction {
    this.functions.push(made);
    this.added.push({ id: made.unitId, parentId: fn.unitId, role, ordinal });
    return made;
  }
}

type SharedRole = keyof typeof SHARED_LOOP_NAMES;

const wordParam = (name: string, values: NewValues): IrParam => ({ value: values.next(), type: I32, name });

function functionOf(
  { fn, ordinal }: DividedLoop,
  role: SharedRole,
  pair: number,
  params: readonly IrParam[],
  instrs: readonly IrInstr[],
  valueCount: number,
): IrFunction {
  const body = { id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs };
  return {
    unitId: createDerivedIrUnitId({ parentId: fn.unitId, role, ordinal }),
    // Two functions of a program can have one name.
    name: `${fn.name}#${pair}${SHARED_LOOP_NAMES[role]}`,
    params,
    resultTypes: [],
    blocks: [{ ...body, terminator: { kind: "return", values: [] } }],
    exported: false,
    valueCount,
    slots: role === "loop-share" ? fn.slots : [],
  };
}
