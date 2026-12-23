// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the argument `locales` that every constructor and function of Intl takes.
import { isObject } from "../temporal/get-option.js";
import { getSlots, typeError } from "../temporal/intrinsics.js";
import { indexOf } from "../temporal/lists.js";
import { min, truncate } from "../temporal/mathematical.js";
import { append, hasProperty, toObject } from "./intrinsics.js";
import { localeIdToString, parseLocaleId } from "./locale-id.js";
import { localeSlots } from "./slots.js";

/** ToLength. */
function toLength(value: unknown): number {
  const length = +(value as number);
  return length >= 1 ? truncate(min(length, 9007199254740991)) : 0;
}

/** The canonical tag of one element of the argument: a tag, an Intl.Locale or an object that converts to a tag. */
function toCanonicalTag(element: unknown): string {
  if (isObject(element)) {
    const slots = getSlots(localeSlots, element);
    if (slots !== undefined) return slots.tag;
  } else if (typeof element !== "string") throw typeError("a locale must be a string or an object");
  return localeIdToString(parseLocaleId(`${element}`));
}

/** CanonicalizeLocaleList. */
export function canonicalizeLocaleList(locales: unknown): string[] {
  const tags: string[] = [];
  if (locales === undefined) return tags;
  if (typeof locales === "string" || (isObject(locales) && getSlots(localeSlots, locales) !== undefined)) {
    append(tags, toCanonicalTag(locales));
    return tags;
  }
  const list = toObject(locales);
  const length = toLength(list.length);
  for (let index = 0; index < length; index++) {
    const key = `${index}`;
    if (!hasProperty(list, key)) continue;
    const tag = toCanonicalTag(list[key]);
    if (indexOf(tags, tag) < 0) append(tags, tag);
  }
  return tags;
}
