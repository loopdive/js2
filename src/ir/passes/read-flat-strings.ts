// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrLoop } from "../analysis/slot-ssa.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { calledIntrinsic, isLoop, isPlainCarrier } from "../core/node-questions.js";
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

/** The flatten helper already returns a flat input unchanged. At a site
 * that runs once, the fast arm above can be folded back into this call. */
export function flattenChoice(instr: IrInstrIf, definitions: IrDefinitions): IrInstrCall | undefined {
  if (instr.then.length || instr.else.length !== 1) return;
  const check = definitions.get(instr.cond);
  const join = instr.else[0]!;
  if (
    check?.kind !== "call" ||
    calledIntrinsic(check) !== "js.object.string-is-flat" ||
    join.kind !== "call" ||
    calledIntrinsic(join) !== "js.object.string-flatten" ||
    check.args[0] !== instr.thenValue ||
    join.args[0] !== instr.thenValue ||
    join.result !== instr.elseValue
  )
    return;
  return { ...join, result: instr.result, site: instr.site };
}

/** A length in position arithmetic. Two projections of the same carrier
 * yield the same string, including through a no-op externref conversion. */
function measuredText(bound: IrValueId, defs: IrDefinitions): IrValueId | undefined {
  const size = defs.get(bound);
  if (size?.kind !== "unary" || size.op !== "i32.trunc_sat_f64_s") return;
  const length = defs.get(size.rand);
  if (length?.kind !== "string.len" || length.inputEncoding !== undefined) return;
  const text = defs.get(length.value);
  if (text?.kind !== "intrinsic" || text.id !== "js.value.as_string") return length.value;
  const carrier = text.args[0]!;
  const copy = defs.get(carrier);
  return copy?.kind === "coerce.to_externref" && isPlainCarrier(defs.get(copy.value)?.resultType)
    ? copy.value
    : carrier;
}

function isCountFromZero(loop: IrLoop, index: IrValueId, defs: IrDefinitions): boolean {
  const at = loop.params!.findIndex((p) => p.result === index);
  if (at < 0) return false;
  const constant = (id: IrValueId) => {
    const instr = defs.get(id);
    return instr?.kind === "const" && instr.value.kind === "i32" ? instr.value.value : undefined;
  };
  const next = defs.get(loop.nexts![at]!);
  return (
    next?.kind === "binary" &&
    next.op === "i32.add" &&
    next.lhs === index &&
    constant(next.rhs) === 1 &&
    constant(loop.inits![at]!) === 0
  );
}

/** (#9906) In for (i = 0; i < text.length; i++), the signed test also
 * proves the unsigned one. Even the last increment cannot wrap since
 * the bound is at most INT32_MAX. Match the actual carried value. */
export function reuseStringBounds(loop: IrLoop, fn: IrFunction): IrLoop {
  if (
    loop.kind !== "for.loop" ||
    !loop.params?.length ||
    !loop.body.some((i) => i.kind === "binary" && i.op === "i32.lt_u")
  )
    return loop;
  const defs = definitionsOf(fn);
  const test = defs.get(loop.condValue);
  if (test?.kind !== "binary" || test.op !== "i32.lt_s") return loop;
  if (!isCountFromZero(loop, test.lhs, defs)) return loop;
  const text = measuredText(test.rhs, defs);
  if (text === undefined) return loop;
  const body = mapArray(loop.body, (i): IrInstr => {
    if (i.kind !== "binary" || i.op !== "i32.lt_u" || i.lhs !== test.lhs || measuredText(i.rhs, defs) !== text)
      return i;
    return {
      kind: "const",
      value: { kind: "i32", value: 1 },
      result: i.result,
      resultType: i.resultType,
      site: i.site,
    };
  });
  return body === loop.body ? loop : { ...loop, body };
}
