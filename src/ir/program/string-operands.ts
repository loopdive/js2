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

/** The substring of the string carrier `text` between the i32 positions `start` and `end`, a native string. */
export function substringText(
  b: Pick<ObjectStaticBuilders, "fresh" | "intrinsic">,
  instr: IrInstr,
  text: IrValueId,
  start: IrValueId,
  end: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const part = b.fresh();
  return [
    realmCall("js.object.string-substring", [text, start, end], part),
    b.intrinsic(instr, "js.value.as_string", [part], result),
  ];
}

/** Append the read of the code unit of the string carrier `text` at the i32 `at` to `body`: an i32, 0 past the end. */
export function codeUnitAt(
  b: Pick<ObjectStaticBuilders, "fresh">,
  body: IrInstr[],
  text: IrValueId,
  at: IrValueId,
): IrValueId {
  const unit = b.fresh();
  body.push(realmCall("js.object.string-char-code-at", [text, at], unit));
  // The Number is NaN past the end, whose integer is 0.
  return positions(b.fresh, body).integer(unit);
}

/** The first code unit of each surrogate half, and how many each half spans. */
const [LEADING, TRAILING, SURROGATES] = [0xd800, 0xdc00, 0x400];

/**
 * Append CodePointAt (§11.1.4) of the string carrier `text` at the i32 `at` to `body`, as the i32 number of code units
 * it spans: two for a leading surrogate followed by a trailing one, else one.
 */
export function codePointWidth(
  b: Pick<ObjectStaticBuilders, "fresh">,
  body: IrInstr[],
  text: IrValueId,
  at: IrValueId,
): IrValueId {
  const p = positions(b.fresh, body);
  const [one, two] = [p.constant(1), p.constant(2)];
  const leading = p.inRange(codeUnitAt(b, body, text, at), LEADING, SURROGATES);
  const trailing = p.inRange(codeUnitAt(b, body, text, p.add(at, one)), TRAILING, SURROGATES);
  return p.select(leading, p.select(trailing, two, one), one);
}

/** Append the search of `literal` in the string carrier `haystack` from the i32 `start` to `body`: its position, or -1. */
export function indexOfLiteral(
  b: ObjectStaticBuilders,
  body: IrInstr[],
  haystack: IrValueId,
  literal: string,
  start: IrValueId,
): IrValueId {
  const [text, needle, index] = Array.from({ length: 3 }, b.fresh);
  body.push(
    b.text(literal, text),
    carried(text, needle),
    realmCall("js.object.string-index-of", [haystack, needle, start], index),
  );
  return index;
}

/** Append the search of `literal` in the string carrier `haystack` to `body`, and answer whether it is there. */
export function holdsLiteral(
  b: ObjectStaticBuilders,
  body: IrInstr[],
  haystack: IrValueId,
  literal: string,
): IrValueId {
  const p = positions(b.fresh, body);
  const index = indexOfLiteral(b, body, haystack, literal, p.constant(0));
  return p.below(p.constant(-1), index);
}
