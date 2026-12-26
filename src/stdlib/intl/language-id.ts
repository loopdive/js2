// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the first part of a tag, `unicode_language_id` of UTS 35: language, script, region and variants.
import { isDigit } from "../shared/ascii.js";
import { positionOf, sliceText } from "../shared/intrinsics.js";
import { toUppercase } from "./intrinsics.js";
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
  withoutField,
} from "./subtags.js";
import { lookup } from "../shared/table.js";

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
 * `id` with the subtags of `replacement`, as in `sr-Latn`, and without `variant`, which the replacement stands for. The
 * language `und` stands for any language, and a script or region counts only where `id` has none.
 */
function replaceLanguage(id: LanguageId, replacement: string, variant: string): LanguageId {
  const hyphen = positionOf(replacement, "-", 0);
  const language = hyphen < 0 ? replacement : sliceText(replacement, 0, hyphen);
  const added = hyphen < 0 ? "" : sliceText(replacement, hyphen + 1, replacement.length);
  return {
    language: language === "und" ? id.language : language,
    script: id.script === "" && added.length === 4 ? added : id.script,
    region: id.region === "" && added.length !== 4 ? added : id.region,
    variants: withoutField(id.variants, variant),
  };
}

/** `id` after the first alias of `language` with one of its variants, or undefined where there is none. */
function replaceWithVariant(id: LanguageId, language: string): LanguageId | undefined {
  for (let index = 0; index < id.variants.length; index++) {
    const variant = id.variants[index]!.key;
    const replacement = lookup(LANGUAGE_ALIASES, `${language}-${variant}`);
    if (replacement !== "") return replaceLanguage(id, replacement, variant);
  }
  return undefined;
}

/**
 * `id` after the aliases of its language, until none is left: `cmn-xiang` is `zh-xiang`, and that is `hsn`. An alias with a
 * variant goes before the one of the language alone.
 */
function replaceLanguageAliases(id: LanguageId): LanguageId {
  const withVariant = replaceWithVariant(id, id.language);
  if (withVariant !== undefined) return replaceLanguageAliases(withVariant);
  const replacement = lookup(LANGUAGE_ALIASES, id.language);
  return replacement === "" ? id : replaceLanguageAliases(replaceLanguage(id, replacement, ""));
}

/** `id` after the aliases that a variant has with any language: `und-aaland` is `und-AX`. */
function replaceVariantAliases(id: LanguageId): LanguageId {
  const replaced = replaceWithVariant(id, "und");
  return replaced === undefined ? id : replaceVariantAliases(replaced);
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

/** `id` after the aliases of its script and region. The sign language of a region has a name of its own: `sgn-US` is `ase`. */
function replaceScriptAndRegion({ language, script, region, variants }: LanguageId): LanguageId {
  const canonicalScript = lookup(SUBTAG_ALIASES, script) || script;
  const canonicalRegion = replaceRegion({ language, script: canonicalScript, region });
  const signLanguage = language === "sgn" ? lookup(LANGUAGE_ALIASES, `sgn-${canonicalRegion}`) : "";
  return {
    language: signLanguage || language,
    script: canonicalScript,
    region: signLanguage === "" ? canonicalRegion : "",
    variants,
  };
}

/** The variants after the aliases of a variant alone. */
function canonicalVariants(variants: readonly Field[]): Field[] {
  const canonical: Field[] = [];
  for (let index = 0; index < variants.length; index++) {
    const { key } = variants[index]!;
    // The alias of `hepburn-heploc` is the only one with two variants: the second stands for both.
    if (key === "hepburn" && fieldValue(variants, "heploc") !== undefined) continue;
    const variant = lookup(SUBTAG_ALIASES, key) || key;
    if (fieldValue(canonical, variant) === undefined) insertField(canonical, variant, "");
  }
  return canonical;
}

/**
 * The canonical form of a unicode_language_id whose subtags are in lower case (UTS 35, "Processing LanguageIds"). That
 * algorithm applies the first alias that matches until none does. With the aliases of CLDR, one round in the order below
 * has the same result: no later step gives a language, a region or a variant that an earlier step has an alias for.
 */
export function canonicalLanguageId(
  language: string,
  script: string,
  region: string,
  variants: readonly Field[],
): LanguageId {
  const id = { language, script: toTitleCase(script), region: toUppercase(region), variants };
  const replaced = replaceVariantAliases(replaceScriptAndRegion(replaceLanguageAliases(id)));
  return {
    language: replaced.language,
    script: replaced.script,
    region: replaced.region,
    variants: canonicalVariants(replaced.variants),
  };
}

/** `id` as a tag. */
export function languageIdToString({ language, script, region, variants }: LanguageId): string {
  const base = `${language}${script === "" ? "" : `-${script}`}${region === "" ? "" : `-${region}`}`;
  return withFields(base, variants);
}
