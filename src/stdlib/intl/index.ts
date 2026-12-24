// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the namespace object Intl, with the functions and types that exist so far.
//
// src/shared/intl-locale-canonicalization.ts (#6809) is an older canonicalizer of tags that only its test uses. #8872 proposes
// to remove it in favour of ./locale-id.ts.
import { defineMember, defineToStringTag } from "../shared/define-member.js";
import { canonicalizeLocaleList } from "./locale-list.js";
import { Locale } from "./locale.js";
import { supportedValuesOf } from "./supported-values.js";

/** The functions of the object Intl. Methods, because a built-in function is no constructor. */
const intlFunctions = {
  getCanonicalLocales(locales: unknown): string[] {
    return canonicalizeLocaleList(locales);
  },

  supportedValuesOf(key: unknown): string[] {
    return supportedValuesOf(key);
  },
};

export const intl: object = {};

function defineType(name: string, type: { readonly prototype: object }): void {
  defineToStringTag(type.prototype, `Intl.${name}`);
  defineMember(intl, name, type);
}

defineToStringTag(intl, "Intl");
defineMember(intl, "getCanonicalLocales", intlFunctions.getCanonicalLocales);
defineMember(intl, "supportedValuesOf", intlFunctions.supportedValuesOf);
defineType("Locale", Locale);
