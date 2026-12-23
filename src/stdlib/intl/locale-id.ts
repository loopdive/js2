// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — a whole tag: `unicode_bcp47_locale_id` of UTS 35, read and brought into its canonical form at once.
import { isDigit, isLetter, toLowercase } from "../temporal/ascii.js";
import { sliceText } from "../temporal/intrinsics.js";
import { positionOf } from "./intrinsics.js";
import { type LanguageId, isLanguage, languageIdToString, takeLanguageId } from "./language-id.js";
import { FIELD_ALIASES } from "./locale-data.js";
import {
  type Field,
  type SubtagCursor,
  fieldValue,
  insertField,
  invalidTag,
  isAlphanumeric,
  isAtEnd,
  subtagCursor,
  takeRun,
  takeSubtag,
  withFields,
} from "./subtags.js";
import { lookup } from "./table.js";

/** A tag in canonical form. */
export interface LocaleId {
  readonly languageId: LanguageId;
  /** The attributes of the extension `u`, as keys. */
  readonly attributes: readonly Field[];
  /** The keywords of the extension `u`. */
  readonly keywords: readonly Field[];
  /** The other extensions, by their letter. */
  readonly extensions: readonly Field[];
  /** The subtags behind `x`, or the empty text. */
  readonly privateUse: string;
}

/** The canonical form of the value of a field of the extensions `u` and `t`. */
function canonicalFieldValue(key: string, value: string): string {
  return lookup(FIELD_ALIASES, `${key === "rg" ? "sd" : key}-${value}`) || value;
}

/** The canonical form of the value of a keyword, where `true` is the default and left out. */
export function canonicalKeywordValue(key: string, value: string): string {
  const canonical = canonicalFieldValue(key, value);
  return canonical === "true" ? "" : canonical;
}

/** The key of a keyword is a letter or digit and a letter, the key of a field of `t` a letter and a digit. */
function isKey(subtag: string, endsWith: (character: string) => boolean): boolean {
  return isAlphanumeric(subtag, 2, 2) && endsWith(subtag[1]!);
}

function takeAttributes(cursor: SubtagCursor): Field[] {
  const attributes: Field[] = [];
  while (isAlphanumeric(cursor.subtag, 3, 8)) {
    const attribute = takeSubtag(cursor);
    if (fieldValue(attributes, attribute) === undefined) insertField(attributes, attribute, "");
  }
  return attributes;
}

/** The keywords at the cursor. Of the same key twice, the first counts. */
function takeKeywords(cursor: SubtagCursor): Field[] {
  const keywords: Field[] = [];
  while (isKey(cursor.subtag, isLetter)) {
    const key = takeSubtag(cursor);
    const value = canonicalKeywordValue(key, takeRun(cursor, 3));
    if (fieldValue(keywords, key) === undefined) insertField(keywords, key, value);
  }
  return keywords;
}

function withoutHyphen(content: string): string {
  return sliceText(content, 1, content.length);
}

/** The content of the extension `t` in canonical form: a language, fields, or both. */
function takeTransform(cursor: SubtagCursor): string {
  const language = isLanguage(cursor.subtag) ? toLowercase(languageIdToString(takeLanguageId(cursor))) : "";
  const fields: Field[] = [];
  while (isKey(cursor.subtag, isDigit) && isLetter(cursor.subtag[0]!)) {
    const key = takeSubtag(cursor);
    const value = takeRun(cursor, 3);
    if (value === "") throw invalidTag(cursor.text);
    insertField(fields, key, canonicalFieldValue(key, value));
  }
  const content = withFields(language, fields);
  return language === "" ? withoutHyphen(content) : content;
}

/** The canonical form of `tag`, or a RangeError where it is no tag (IsWellFormedLanguageTag, CanonicalizeUnicodeLocaleId). */
export function parseLocaleId(tag: string): LocaleId {
  const cursor = subtagCursor(toLowercase(tag));
  const languageId = takeLanguageId(cursor);
  let attributes: Field[] = [];
  let keywords: Field[] = [];
  const extensions: Field[] = [];
  let letters = "";
  while (isAlphanumeric(cursor.subtag, 1, 1) && cursor.subtag !== "x") {
    const letter = takeSubtag(cursor);
    if (positionOf(letters, letter, 0) >= 0) throw invalidTag(tag);
    letters += letter;
    if (letter === "u") {
      attributes = takeAttributes(cursor);
      keywords = takeKeywords(cursor);
      if (attributes.length === 0 && keywords.length === 0) throw invalidTag(tag);
    } else {
      insertField(extensions, letter, requireContent(letter === "t" ? takeTransform(cursor) : takeRun(cursor, 2), tag));
    }
  }
  const privateUse = takePrivateUse(cursor);
  if (!isAtEnd(cursor)) throw invalidTag(tag);
  return { languageId, attributes, keywords, extensions, privateUse };
}

function requireContent(content: string, tag: string): string {
  if (content === "") throw invalidTag(tag);
  return content;
}

function takePrivateUse(cursor: SubtagCursor): string {
  if (cursor.subtag !== "x") return "";
  takeSubtag(cursor);
  return requireContent(takeRun(cursor, 1), cursor.text);
}

/** `id` as a tag. */
export function localeIdToString({ languageId, attributes, keywords, extensions, privateUse }: LocaleId): string {
  const all: Field[] = [];
  for (let index = 0; index < extensions.length; index++)
    insertField(all, extensions[index]!.key, extensions[index]!.value);
  const unicode = withFields(withFields("", attributes), keywords);
  if (unicode !== "") insertField(all, "u", withoutHyphen(unicode));
  const tag = withFields(languageIdToString(languageId), all);
  return privateUse === "" ? tag : `${tag}-x-${privateUse}`;
}
