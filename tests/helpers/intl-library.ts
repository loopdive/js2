// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — src/stdlib/intl as one JavaScript text, joined as ./temporal-library.ts joins Temporal, with the modules that both
// libraries use in front.
import { linkedModule } from "./temporal-library.js";

/** A module stands after every module whose values it uses. The paths are relative to src/stdlib/temporal. */
export const INTL_MODULES = [
  "intrinsics",
  "define-member",
  "lists",
  "ascii",
  "get-option",
  "mathematical",
  "../intl/intrinsics",
  "../intl/locale-data",
  "../intl/table",
  "../intl/subtags",
  "../intl/likely-subtags",
  "../intl/language-id",
  "../intl/locale-id",
  "../intl/slots",
  "../intl/locale-list",
  "../intl/locale",
  "../intl/supported-values",
  "../intl/index",
] as const;

/** The library. It replaces the global object's property `Intl` when it runs, as a library in a program does (#8373). */
export function linkedIntlLibrary(): string {
  return `${INTL_MODULES.map(linkedModule).join("")}defineMember(globalThis, "Intl", intl);\n`;
}
