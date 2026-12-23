// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the first part of a tag, `unicode_language_id` of UTS 35: language, script, region and variants.
import { isDigit } from "../temporal/ascii.js";
import { sliceText } from "../temporal/intrinsics.js";
import { positionOf, toUppercase } from "./intrinsics.js";
import { LANGUAGE_ALIASES, SUBTAG_ALIASES } from "./locale-data.js";
import { likelySubtags } from "./likely-subtags.js";
import {
  type Field,
  type SubtagCursor,
  fieldValue,
  insertField,
  invalidTag,
  isAlphabetic,
  isAlphanumeric,
  isNumeric,
  takeSubtag,
  withFields,
} from "./subtags.js";
import { lookup } from "./table.js";

/** The subtags of a language in canonical case. An absent script or region is the empty text. */
export interface BaseSubtags {
  readonly language: string;
  readonly script: string;
  readonly region: string;
}

export interface LanguageId extends BaseSubtags {
  /** The variants are the keys. */
  readonly variants: readonly Field[];
}

/** unicode_language_subtag. */
export function isLanguage(subtag: string): boolean {
  return isAlphabetic(subtag, 2, 3) || isAlphabetic(subtag, 5, 8);
}

/** unicode_script_subtag. */
export function isScript(subtag: string): boolean {
  return isAlphabetic(subtag, 4, 4);
}

/** unicode_region_subtag. */
export function isRegion(subtag: string): boolean {
  return isAlphabetic(subtag, 2, 2) || isNumeric(subtag, 3);
}

/** unicode_variant_subtag. */
function isVariant(subtag: string): boolean {
  return isAlphanumeric(subtag, 5, 8) || (isAlphanumeric(subtag, 4, 4) && isDigit(subtag[0]!));
}

/** The variants at the cursor. The same one twice is an error. */
export function takeVariants(cursor: SubtagCursor): Field[] {
  const variants: Field[] = [];
  while (isVariant(cursor.subtag)) {
    const variant = takeSubtag(cursor);
    if (fieldValue(variants, variant) !== undefined) throw invalidTag(cursor.text);
    insertField(variants, variant, "");
  }
  return variants;
}

/** The unicode_language_id at the cursor, in canonical form. */
export function takeLanguageId(cursor: SubtagCursor): LanguageId {
  if (!isLanguage(cursor.subtag)) throw invalidTag(cursor.text);
  const language = takeSubtag(cursor);
  const script = isScript(cursor.subtag) ? takeSubtag(cursor) : "";
  const region = isRegion(cursor.subtag) ? takeSubtag(cursor) : "";
  return canonicalLanguageId(language, script, region, takeVariants(cursor));
}

function toTitleCase(text: string): string {
  return `${toUppercase(sliceText(text, 0, 1))}${sliceText(text, 1, text.length)}`;
}

/**
 * `id` with the subtags of `replacement`, as in `sr-Latn`. The language `und` stands for any language, and a script or
 * region counts only where `id` has none.
 */
function replaceLanguage(id: BaseSubtags, replacement: string): BaseSubtags {
  const hyphen = positionOf(replacement, "-", 0);
  const language = hyphen < 0 ? replacement : sliceText(replacement, 0, hyphen);
  const added = hyphen < 0 ? "" : sliceText(replacement, hyphen + 1, replacement.length);
  return {
    language: language === "und" ? id.language : language,
    script: id.script === "" && added.length === 4 ? added : id.script,
    region: id.region === "" && added.length !== 4 ? added : id.region,
  };
}

/** The region that replaces `region`. Of several, the likely one of the language and script, or else the first. */
function replaceRegion({ language, script, region }: BaseSubtags): string {
  const regions = lookup(SUBTAG_ALIASES, region);
  const space = positionOf(regions, " ", 0);
  if (space < 0) return regions === "" ? region : regions;
  const likely = likelySubtags({ language, script, region: "" });
  if (likely !== undefined && positionOf(regions, likely.region, 0) >= 0) return likely.region;
  return sliceText(regions, 0, space);
}

/** The canonical form of a unicode_language_id whose subtags are in lower case (UTS 35, "Canonical Unicode Locale Identifiers"). */
export function canonicalLanguageId(
  language: string,
  script: string,
  region: string,
  variants: readonly Field[],
): LanguageId {
  let id: BaseSubtags = { language, script: toTitleCase(script), region: toUppercase(region) };
  const canonicalVariants: Field[] = [];
  for (let index = 0; index < variants.length; index++) {
    const variant = variants[index]!.key;
    const replacement =
      lookup(LANGUAGE_ALIASES, `${id.language}-${variant}`) || lookup(LANGUAGE_ALIASES, `und-${variant}`);
    if (replacement !== "") id = replaceLanguage(id, replacement);
    // The rule for `hepburn-heploc` is the only one with two variants: the second stands for both.
    else if (variant !== "hepburn" || fieldValue(variants, "heploc") === undefined)
      insertVariant(canonicalVariants, lookup(SUBTAG_ALIASES, variant) || variant);
  }
  const replacement = lookup(LANGUAGE_ALIASES, id.language);
  if (replacement !== "") id = replaceLanguage(id, replacement);
  id = { language: id.language, script: lookup(SUBTAG_ALIASES, id.script) || id.script, region: id.region };
  const canonicalRegion = replaceRegion(id);
  // The sign language of a region has a name of its own: `sgn-US` is `ase`.
  const signLanguage = id.language === "sgn" ? lookup(LANGUAGE_ALIASES, `sgn-${canonicalRegion}`) : "";
  return {
    language: signLanguage || id.language,
    script: id.script,
    region: signLanguage === "" ? canonicalRegion : "",
    variants: canonicalVariants,
  };
}

function insertVariant(variants: Field[], variant: string): void {
  if (fieldValue(variants, variant) === undefined) insertField(variants, variant, "");
}

/** `id` as a tag. */
export function languageIdToString({ language, script, region, variants }: LanguageId): string {
  const base = `${language}${script === "" ? "" : `-${script}`}${region === "" ? "" : `-${region}`}`;
  return withFields(base, variants);
}
