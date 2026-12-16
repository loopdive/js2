// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7931) The string operands of the built-in String and RegExp methods: ToString of an argument (one the call does
 * not pass is "undefined"), as a native string or as the carrier the realm's string callables take, and whether a
 * string holds a literal.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { carried } from "./dynamic-value-types.js";
import { positions } from "./string-positions.js";

/** ToString of an argument into the native string `result`. */
export const argumentText = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] => (value === undefined ? [b.text("undefined", result)] : b.stringOf(instr, value, result));

/** ToString of an argument into the carrier `result`. */
export function argumentString(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const text = b.fresh();
  return [...argumentText(b, instr, value, text), carried(text, result)];
}

/** Append the search of `literal` in the string carrier `haystack` to `body`, and answer whether it is there. */
export function holdsLiteral(
  b: ObjectStaticBuilders,
  body: IrInstr[],
  haystack: IrValueId,
  literal: string,
): IrValueId {
  const [text, needle, index] = Array.from({ length: 3 }, b.fresh);
  const p = positions(b.fresh, body),
    zero = p.constant(0);
  body.push(
    b.text(literal, text),
    carried(text, needle),
    realmCall("js.object.string-index-of", [haystack, needle, zero], index),
  );
  return p.below(p.constant(-1), index);
}
