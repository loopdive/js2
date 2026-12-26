// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the namespace object Intl with its function for tags. scripts/build-intl-library.mjs adds the constructors and
// supportedValuesOf, each for the programs that use it.
//
// src/shared/intl-locale-canonicalization.ts (#6809) is an older canonicalizer of tags that only its test uses. #8872 proposes
// to remove it in favour of ./locale-id.ts.
import { defineMember, defineToStringTag } from "../shared/define-member.js";
import { defineProperty } from "../shared/intrinsics.js";
import { canonicalizeLocaleList } from "./locale-list.js";

/** A method, because a built-in function is no constructor. */
const { getCanonicalLocales } = {
  getCanonicalLocales(locales: unknown): string[] {
    return canonicalizeLocaleList(locales);
  },
};

export const intl: object = {};
defineToStringTag(intl, "Intl");
defineMember(intl, "getCanonicalLocales", getCanonicalLocales);

const { prototype: objectPrototype, setPrototypeOf } = Object;

/** Adds the constructor of an object to Intl. */
export function defineType(name: string, type: { readonly prototype: object }): void {
  // The joined library may have the constructor under another name.
  defineProperty(type, "name", { value: name });
  // One that extends null has taken none.
  setPrototypeOf(type.prototype, objectPrototype);
  defineToStringTag(type.prototype, `Intl.${name}`);
  defineMember(intl, name, type);
}
