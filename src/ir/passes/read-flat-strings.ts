// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { calledIntrinsic, isLoop } from "../core/node-questions.js";
import {
  asValueId,
  flatMapArray,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrInstrIf,
  type IrValueId,
} from "../nodes.js";
import { realmCall } from "../program/dynamic-realm-calls.js";
import { F64, STRING, numberConst } from "../program/dynamic-value-types.js";
import { positions } from "../program/string-positions.js";

/**
 * (#9133) A loop reads the units of a flat string without a call: a test that it is flat, a test of the index and a
 * load. A string joined from others answers the flat string it keeps, which takes a call. Outside of a loop the one call
 * for everything is smaller.
 */
export function readFlatStrings(fn: IrFunction): IrFunction {
  let { valueCount } = fn;
  const fresh = (): IrValueId => asValueId(valueCount++);
  const rewrite = (buffer: readonly IrInstr[], repeats: boolean): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      if (repeats && calledIntrinsic(instr) === "js.object.string-char-code-at")
        return unitOrNaN(instr as IrInstrCall, fresh);
      const inner = repeats || isLoop(instr);
      return mapNestedBuffers(instr, (nested) => rewrite(nested, inner));
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs, false);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount };
}

function unitOrNaN({ args, result, site }: IrInstrCall, fresh: () => IrValueId): readonly IrInstr[] {
  const [text, at] = args as [IrValueId, IrValueId];
  const [isFlat, joined, flat] = [fresh(), fresh(), fresh()];
  const [unit, number, none] = [fresh(), fresh(), fresh()];
  const body: IrInstr[] = [];
  const choose = (choice: Omit<IrInstrIf, "kind">): void => void body.push({ kind: "if", ...choice });
  body.push(realmCall("js.object.string-is-flat", [text], isFlat));
  choose({
    cond: isFlat,
    then: [],
    thenValue: text,
    else: [realmCall("js.object.string-flatten", [text], joined)],
    elseValue: joined,
    result: flat,
    resultType: STRING,
  });
  const p = positions(fresh, body);
  choose({
    cond: p.isIndexBelow(at, p.length(text)),
    then: [
      realmCall("js.object.flat-string-unit", [flat, at], unit),
      { kind: "unary", op: "f64.convert_i32_s", rand: unit, result: number, resultType: F64 },
    ],
    thenValue: number,
    else: [numberConst(NaN, none)],
    elseValue: none,
    result,
    resultType: F64,
  });
  return body.map((instr) => ({ ...instr, site }));
}
