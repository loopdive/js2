// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the argument `locales` that every constructor and function of Intl takes.
import { isObject } from "../shared/get-option.js";
import { append, getSlots, typeError } from "../shared/intrinsics.js";
import { indexOf } from "../shared/lists.js";
import { min, truncate } from "../shared/mathematical.js";
import { hasProperty, toObject } from "./intrinsics.js";
import { localeIdToString, parseLocaleId } from "./locale-id.js";
import { localeSlots } from "./slots.js";

/** ToLength. */
export function toLength(value: unknown): number {
  const length = +(value as number);
  return length >= 1 ? truncate(min(length, 9007199254740991)) : 0;
}

/** The tag that `value` stands for: a string, an Intl.Locale or an object that converts to a string. */
export function toTag(value: unknown): string {
  if (typeof value === "string") return value;
  if (!isObject(value)) throw typeError("a locale must be a string or an object");
  const slots = getSlots(localeSlots, value);
  return slots === undefined ? `${value}` : slots.tag;
}

function toCanonicalTag(value: unknown): string {
  return localeIdToString(parseLocaleId(toTag(value)));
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
