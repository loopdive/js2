// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10985) A text that has at most one code unit by the facts, as a number: its content is 0 for the empty text, else one
 * more than the unit, and a negative number for null and undefined. So a scanner compares numbers where its source
 * compares texts, and two contents have the order of their texts. The text itself is made where a use needs it.
 */
import type { ts } from "../../ts-api.js";
import { i32 } from "../arrays/place-loops.js";
import { type Absence, canBe } from "../analysis/object-flow/sealed-layouts.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irString } from "../core/types.js";
import { BOOLEAN, type CharacterStorage, F64, I32 } from "./sealed-shapes.js";
import { Notes } from "./value-notes.js";

export const EMPTY = 0;
const ABSENT: Readonly<Record<Absence, number>> = { null: -1, undefined: -2 };
/** What a longer text counts as where it is compared with a character. */
const LONGER = -3;

/** A value that is a text of at most one unit, or null or undefined where `absent` says so. */
interface Character {
  readonly content: IrValueId;
  readonly absent: CharacterStorage["absent"];
}

const characters = new Notes<Character>();
export const noteCharacter = (builder: IrFunctionBuilder, value: IrValueId, character: Character): void =>
  characters.set(builder, value, character);

/** What `value` is known as, or the text that it was boxed from. */
export const characterOf = (builder: IrFunctionBuilder, value: IrValueId): Character | undefined =>
  characters.get(builder, value) ?? characters.get(builder, builder.boxOperand(value) ?? value);

/** The content of a text of the program. */
export const contentOfLiteral = (text: string): number =>
  text.length > 1 ? LONGER : text === "" ? EMPTY : text.charCodeAt(0) + 1;

/** One more than the unit of `text` at the i32 `place`, 0 where it has none there. */
export function contentAt(builder: IrFunctionBuilder, text: IrValueId, place: IrValueId): IrValueId {
  const unit = builder.emitCall(irIntrinsicFuncRef("js.object.string-char-code-at"), [text, place], F64)!;
  // NaN, which stands for no unit, becomes 0.
  const next = builder.emitBinary("f64.add", unit, builder.emitConst({ kind: "f64", value: 1 }, F64), F64);
  return builder.emitUnary("i32.trunc_sat_f64_s", next, I32);
}

/** The content of a text that has at most one unit by the facts. */
export function contentOfShort(builder: IrFunctionBuilder, text: IrValueId): IrValueId {
  const known = builder.constantText(text);
  return known === undefined ? contentAt(builder, text, i32(builder, 0)) : i32(builder, contentOfLiteral(known));
}

/** The content of any text, to compare it. */
function contentOfText(builder: IrFunctionBuilder, text: IrValueId): IrValueId {
  if (builder.constantText(text) !== undefined) return contentOfShort(builder, text);
  const one = builder.emitConst({ kind: "f64", value: 1 }, F64);
  return builder.emitIfElseValue(
    builder.emitBinary("f64.gt", builder.emitStringLen(text), one, BOOLEAN),
    () => i32(builder, LONGER),
    () => contentOfShort(builder, text),
    I32,
  );
}

export const contentOfAbsent = (builder: IrFunctionBuilder, which: Absence): IrValueId => i32(builder, ABSENT[which]);

/** `content`, with undefined in place of the empty text. */
export const emptyAsUndefined = (builder: IrFunctionBuilder, content: IrValueId): IrValueId =>
  builder.emitSelect(content, content, contentOfAbsent(builder, "undefined"), I32);

/** The unit of a content that has one. */
export const unitOf = (builder: IrFunctionBuilder, content: IrValueId): IrValueId =>
  builder.emitBinary("i32.sub", content, i32(builder, 1), I32);

/** The text of a content that stands for one. */
export const textOfContent = (builder: IrFunctionBuilder, content: IrValueId): IrValueId =>
  builder.emitIfElseValue(
    content,
    () => builder.emitCall(irIntrinsicFuncRef("js.object.text-of-unit"), [unitOf(builder, content)], irString)!,
    () => builder.emitStringConst(""),
    irString,
  );

/** `value` compared with a character: known as one itself, or a text of any length. */
function comparedWith(builder: IrFunctionBuilder, value: IrValueId): Character | undefined {
  const known = characterOf(builder, value);
  if (known) return known;
  const text = builder.boxOperand(value) ?? value;
  return builder.typeOf(text).kind === "string"
    ? { content: contentOfText(builder, text), absent: "never" }
    : undefined;
}

/** Two values as contents, where one is known as a character and the other at least as a text. */
function comparedContents(
  builder: IrFunctionBuilder,
  one: IrValueId,
  other: IrValueId,
): readonly [Character, Character] | undefined {
  if (!characterOf(builder, one) && !characterOf(builder, other)) return undefined;
  const left = comparedWith(builder, one);
  const right = left && comparedWith(builder, other);
  return right && [left, right];
}

/** Whether a content is less than 0, which null and undefined are. */
export const isAbsent = (builder: IrFunctionBuilder, { content }: Character): IrValueId =>
  builder.emitBinary("i32.lt_s", content, i32(builder, 0), BOOLEAN);

const isPresent = (builder: IrFunctionBuilder, { content }: Character): IrValueId =>
  builder.emitBinary("i32.ge_s", content, i32(builder, 0), BOOLEAN);

/** The truth of a text, null or undefined. */
export const isTrueCharacter = (builder: IrFunctionBuilder, { content }: Character): IrValueId =>
  builder.emitBinary("i32.gt_s", content, i32(builder, EMPTY), BOOLEAN);

/** Whether the character is `which` alone. */
export const isAbsentAs = (builder: IrFunctionBuilder, { content }: Character, which: Absence): IrValueId =>
  builder.emitBinary("i32.eq", content, contentOfAbsent(builder, which), BOOLEAN);

/** Whether two values are equal of which one is known as a character; undefined where nothing says that the other is a text. */
export function sameCharacter(
  builder: IrFunctionBuilder,
  one: IrValueId,
  other: IrValueId,
  isLoose: boolean,
): IrValueId | undefined {
  const compared = comparedContents(builder, one, other);
  if (!compared) return undefined;
  const isEqual = builder.emitBinary("i32.eq", compared[0].content, compared[1].content, BOOLEAN);
  if (!isLoose || compared.some(({ absent }) => absent === "never")) return isEqual;
  const [left, right] = compared.map((character) => isAbsent(builder, character));
  return builder.emitBinary("i32.or", isEqual, builder.emitBinary("i32.and", left!, right!, BOOLEAN), BOOLEAN);
}

/** What each order says of two numbers, of which NaN has none. */
const ORDERS = {
  "i32.lt_s": (one: number, other: number) => one < other,
  "i32.le_s": (one: number, other: number) => one <= other,
  "i32.gt_s": (one: number, other: number) => one > other,
  "i32.ge_s": (one: number, other: number) => one >= other,
} as const;
type Order = keyof typeof ORDERS;

/** What `null` in place of the character gives, which counts as 0: known beside a text of the program alone. */
function orderOfNull(builder: IrFunctionBuilder, order: Order, one: IrValueId, other: IrValueId): boolean | undefined {
  const [left, right] = [one, other].map((value) => builder.constantText(value));
  return left === undefined && right === undefined ? undefined : ORDERS[order](Number(left ?? 0), Number(right ?? 0));
}

/** `one < other` and the like for two values that are each a character or a text of the program as short. */
export function orderOfCharacters(
  builder: IrFunctionBuilder,
  order: Order,
  one: IrValueId,
  other: IrValueId,
): IrValueId | undefined {
  const isShort = (value: IrValueId): boolean => {
    const text = builder.constantText(value);
    return text === undefined ? characterOf(builder, value) !== undefined : text.length < 2;
  };
  const compared = isShort(one) && isShort(other) ? comparedContents(builder, one, other) : undefined;
  if (!compared) return undefined;
  const nullable = compared.filter(({ absent }) => absent !== "never");
  const ofNull = nullable.some(({ absent }) => canBe(absent, "null")) && orderOfNull(builder, order, one, other);
  if (ofNull === undefined) return undefined;
  // Undefined is NaN there, which has no order.
  const ofTexts = nullable.reduce(
    (all, each) => builder.emitBinary("i32.and", all, isPresent(builder, each), BOOLEAN),
    builder.emitBinary(order, compared[0].content, compared[1].content, BOOLEAN),
  );
  return ofNull ? builder.emitBinary("i32.or", ofTexts, isAbsentAs(builder, nullable[0]!, "null"), BOOLEAN) : ofTexts;
}
