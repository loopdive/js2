// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — reading a tag subtag by subtag, and the sorted lists of its fields.
import { isDigit, isLetter } from "../shared/ascii.js";
import { rangeError, sliceText } from "../shared/intrinsics.js";
import { max } from "../shared/mathematical.js";
import { append, positionOf } from "./intrinsics.js";

/** A place in a text of subtags. */
export interface SubtagCursor {
  readonly text: string;
  /** The subtag at the cursor. It is empty behind the last one. */
  subtag: string;
  /** The position behind `subtag`, and behind the last one a position outside the text. */
  end: number;
}

/** A cursor at the first subtag of `text`, which is in lower case. */
export function subtagCursor(text: string): SubtagCursor {
  const cursor = { text, subtag: "", end: -1 };
  takeSubtag(cursor);
  return cursor;
}

/** The subtag at the cursor, which moves on. */
export function takeSubtag(cursor: SubtagCursor): string {
  const { text, subtag, end } = cursor;
  const start = end + 1;
  const hyphen = positionOf(text, "-", start);
  cursor.end = hyphen < 0 ? max(start, text.length) : hyphen;
  cursor.subtag = sliceText(text, start, cursor.end);
  return subtag;
}

/** Whether no subtag is left, not even an empty one behind a last hyphen. */
export function isAtEnd({ text, end }: SubtagCursor): boolean {
  return end > text.length;
}

export function invalidTag(text: string): RangeError {
  return rangeError(`Incorrect locale information provided: ${text}`);
}

/** Whether `subtag` has `shortest` to `longest` characters and all of them are of the class. */
function hasOnly(
  subtag: string,
  isInClass: (character: string) => boolean,
  shortest: number,
  longest: number,
): boolean {
  if (subtag.length < shortest || subtag.length > longest) return false;
  for (let index = 0; index < subtag.length; index++) {
    if (!isInClass(subtag[index]!)) return false;
  }
  return true;
}

export function isAlphabetic(subtag: string, shortest: number, longest: number): boolean {
  return hasOnly(subtag, isLetter, shortest, longest);
}

export function isNumeric(subtag: string, length: number): boolean {
  return hasOnly(subtag, isDigit, length, length);
}

export function isAlphanumeric(subtag: string, shortest: number, longest: number): boolean {
  return hasOnly(subtag, isLetterOrDigit, shortest, longest);
}

function isLetterOrDigit(character: string): boolean {
  return isLetter(character) || isDigit(character);
}

/** The subtags at the cursor that have `shortest` to 8 letters or digits, or the empty text. */
export function takeRun(cursor: SubtagCursor, shortest: number): string {
  let run = "";
  while (isAlphanumeric(cursor.subtag, shortest, 8)) run += `${run === "" ? "" : "-"}${takeSubtag(cursor)}`;
  return run;
}

/** A subtag with the subtags that belong to it: a key with its value, the letter of an extension with its content. */
export interface Field {
  readonly key: string;
  readonly value: string;
}

/** The value of `key`, or undefined where `fields` has none. */
export function fieldValue(fields: readonly Field[], key: string): string | undefined {
  for (let index = 0; index < fields.length; index++) {
    if (fields[index]!.key === key) return fields[index]!.value;
  }
  return undefined;
}

/** Whether `left` stands behind `right`, by key and then by value. */
function isBehind(left: Field, right: Field): boolean {
  return left.key > right.key || (left.key === right.key && left.value > right.value);
}

/** Puts a field into its place in `fields`, which are sorted. */
export function insertField(fields: Field[], key: string, value: string): void {
  const field = { key, value };
  append(fields, field);
  let index = fields.length - 1;
  for (; index > 0 && isBehind(fields[index - 1]!, field); index--) fields[index] = fields[index - 1]!;
  fields[index] = field;
}

/** `fields` without the field `key`. */
export function withoutField(fields: readonly Field[], key: string): Field[] {
  const rest: Field[] = [];
  for (let index = 0; index < fields.length; index++) {
    if (fields[index]!.key !== key) append(rest, fields[index]!);
  }
  return rest;
}

/** `text` with the fields behind it. */
export function withFields(text: string, fields: readonly Field[]): string {
  let result = text;
  for (let index = 0; index < fields.length; index++) {
    const { key, value } = fields[index]!;
    result += value === "" ? `-${key}` : `-${key}-${value}`;
  }
  return result;
}

/** `content` without the hyphen that {@link withFields} puts in front of the first field. */
export function withoutHyphen(content: string): string {
  return sliceText(content, 1, content.length);
}
