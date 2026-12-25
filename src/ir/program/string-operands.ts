// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7931) The string operands of the built-in String and RegExp methods: ToString of an argument (one the call does
 * not pass is "undefined"), as a native string or as the carrier most of the realm's string callables take, and whether
 * a string holds a literal or (#8903) which literal it is.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { type Arm, type ChainBuilders, I32 } from "./dynamic-value-chains.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { type Positions, positions } from "./string-positions.js";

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

/** `then` where the argument `value` is undefined; any other value is the abort `reason`. */
export const whereAbsent =
  (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, then: Arm, reason: string): Arm =>
  (r) => {
    const absent = b.holds(instr, value, ["undefined"]);
    return [...absent.instrs, b.branch(absent.cond, then, (s) => b.abort(instr, reason, s), r, CARRIER)];
  };

/** (#9135) ToNumber of a position or count argument into the Number `result`; one the call does not pass is 0. */
export const argumentNumber = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] => (value === undefined ? [numberConst(0, result)] : b.toNumber(instr, value, result));

/** (#8903) The arm of the one of `cases` whose literal the string carrier `value` is, else `otherwise`. */
export const byLiteral = (
  b: Pick<ChainBuilders, "fresh" | "text" | "intrinsic" | "branch">,
  instr: IrInstr,
  value: IrValueId,
  cases: readonly (readonly [literal: string, arm: Arm])[],
  otherwise: Arm,
  resultType: IrType,
): Arm =>
  cases.reduceRight<Arm>(
    (next, [literal, arm]) =>
      (r) => {
        const [text, candidate, same] = [b.fresh(), b.fresh(), b.fresh()];
        return [
          b.text(literal, text),
          carried(text, candidate),
          b.intrinsic(instr, "js.value.strict_eq", [value, candidate], same),
          b.branch(same, arm, next, r, resultType),
        ];
      },
    otherwise,
  );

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

/** Append the read of the code unit of the native string `text` at the i32 `at` to `body`: an i32, 0 past the end. */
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

/** The first code unit of each surrogate half, how many each half spans, and the first code point of a pair. */
export const [LEADING_SURROGATE, TRAILING_SURROGATE, SURROGATE_COUNT, SUPPLEMENTARY] = [0xd800, 0xdc00, 0x400, 0x10000];

/**
 * Append CodePointAt (§11.1.4) of the native string `text` at the i32 `at` to `body`: `single` of the code unit there,
 * or `pair` of it and the one after it where they are a leading and a trailing surrogate. An i32.
 */
function whereSurrogates(
  b: Pick<ObjectStaticBuilders, "fresh">,
  body: IrInstr[],
  text: IrValueId,
  at: IrValueId,
  pair: (p: Positions, unit: IrValueId, next: IrValueId) => IrValueId,
  single: (p: Positions, unit: IrValueId) => IrValueId,
): IrValueId {
  const p = positions(b.fresh, body);
  const unit = codeUnitAt(b, body, text, at);
  const elseValue = single(p, unit);
  const [then, result] = [[] as IrInstr[], b.fresh()];
  // Text is rarely past U+FFFF, so only a leading surrogate has the next unit read.
  const cond = p.inRange(unit, LEADING_SURROGATE, SURROGATE_COUNT);
  const inside = positions(b.fresh, then);
  const next = codeUnitAt(b, then, text, inside.add(at, inside.constant(1)));
  const isPair = inside.inRange(next, TRAILING_SURROGATE, SURROGATE_COUNT);
  const thenValue = inside.select(isPair, pair(inside, unit, next), elseValue);
  body.push({ kind: "if", cond, then, thenValue, else: [], elseValue, result, resultType: I32 });
  return result;
}

/** Append how many units the code point of the native string `text` at the i32 `at` spans to `body`: an i32, 2 for a pair. */
export const codePointWidth = (
  b: Pick<ObjectStaticBuilders, "fresh">,
  body: IrInstr[],
  text: IrValueId,
  at: IrValueId,
): IrValueId =>
  whereSurrogates(
    b,
    body,
    text,
    at,
    (p) => p.constant(2),
    (p) => p.constant(1),
  );

/** Append the code point of the native string `text` at the i32 `at`, an index of it, to `body`: an i32. */
export const codePointValue = (
  b: Pick<ObjectStaticBuilders, "fresh">,
  body: IrInstr[],
  text: IrValueId,
  at: IrValueId,
): IrValueId =>
  whereSurrogates(
    b,
    body,
    text,
    at,
    (p, unit, next) => {
      // UTF16SurrogatePairToCodePoint (§11.1.3), its constants folded into one.
      const bias = p.constant(SUPPLEMENTARY - LEADING_SURROGATE * SURROGATE_COUNT - TRAILING_SURROGATE);
      return p.add(p.add(p.times(unit, p.constant(SURROGATE_COUNT)), next), bias);
    },
    (_, unit) => unit,
  );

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
