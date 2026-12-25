// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — which of the locales a type has data for a program gets (ECMA-402, "Locale and Parameter Negotiation"). "best fit"
// is "lookup" here, as the specification allows.
import { toLowercase } from "../shared/ascii.js";
import type { PropertyBag } from "../shared/get-option.js";
import { sliceText } from "../shared/intrinsics.js";
import { indexOf } from "../shared/lists.js";
import { append } from "./intrinsics.js";
import { type LocaleId, canonicalKeywordValue, localeIdToString, parseLocaleId } from "./locale-id.js";
import { type Field, fieldValue, insertField } from "./subtags.js";

/** What a type has for one locale: for each key of the extension `u` the values, the default first. */
export type KeywordValues = Readonly<Record<string, readonly (string | null)[] | undefined>>;

const NO_FIELDS: readonly Field[] = [];

function withKeywords(id: LocaleId, keywords: readonly Field[]): LocaleId {
  const { languageId, extensions, privateUse } = id;
  return { languageId, attributes: NO_FIELDS, keywords, extensions, privateUse };
}

function lastHyphen(tag: string): number {
  let position = tag.length - 1;
  while (position >= 0 && tag[position] !== "-") position--;
  return position;
}

/** The longest beginning of `tag` in `available`, or undefined (LookupMatchingLocaleByPrefix, step 1.d). */
function longestAvailable(available: readonly string[], tag: string): string | undefined {
  let candidate = tag;
  while (indexOf(available, candidate) < 0) {
    let end = lastHyphen(candidate);
    if (end < 0) return undefined;
    // A single letter does not stand at the end of a tag.
    if (candidate[end - 2] === "-") end -= 2;
    candidate = sliceText(candidate, 0, end);
  }
  return candidate;
}

/** FilterLocales. */
export function filterLocales(available: readonly string[], requested: readonly string[]): string[] {
  const supported: string[] = [];
  for (let index = 0; index < requested.length; index++) {
    const tag = requested[index]!;
    if (longestAvailable(available, localeIdToString(withKeywords(parseLocaleId(tag), NO_FIELDS))) !== undefined)
      append(supported, tag);
  }
  return supported;
}

export interface ResolvedLocale {
  /** The tag that `resolvedOptions` shows. */
  readonly locale: string;
  /** The locale whose data the type uses. */
  readonly dataLocale: string;
  /** For each key the value to use, in the order of the keys asked for. */
  readonly values: readonly (string | null | undefined)[];
}

/** ResolveLocale. `optionValue` answers the option for a key. The first of `available` is the default locale. */
export function resolveLocale(
  available: readonly string[],
  requested: readonly string[],
  keys: readonly string[],
  options: PropertyBag,
  keywordValues: (dataLocale: string) => KeywordValues,
): ResolvedLocale {
  let dataLocale: string | undefined;
  let asked = NO_FIELDS;
  for (let index = 0; index < requested.length && dataLocale === undefined; index++) {
    const id = parseLocaleId(requested[index]!);
    dataLocale = longestAvailable(available, localeIdToString(withKeywords(id, NO_FIELDS)));
    if (dataLocale !== undefined) asked = id.keywords;
  }
  dataLocale ??= available[0]!;
  const offered = keywordValues(dataLocale);
  const values: (string | null | undefined)[] = [];
  const kept: Field[] = [];
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    const choices = (offered[key] ?? []) as readonly string[];
    const inTag = fieldValue(asked, key);
    const fromTag = inTag === "" ? "true" : inTag;
    const isOffered = fromTag !== undefined && indexOf(choices, fromTag) >= 0;
    let value = isOffered ? fromTag : choices[0];
    const option = options[key] as string | null | undefined;
    const wanted = typeof option === "string" ? canonicalKeywordValue(key, toLowercase(option)) || "true" : option;
    if (wanted !== undefined && wanted !== value && indexOf(choices, wanted as string) >= 0) value = wanted as string;
    else if (isOffered) insertField(kept, key, inTag!);
    append(values, value);
  }
  const locale = kept.length === 0 ? dataLocale : localeIdToString(withKeywords(parseLocaleId(dataLocale), kept));
  return { locale, dataLocale, values };
}
