// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the Intl library as one JavaScript text, as a program gets it (#8873), and its own modules.
import { readdirSync } from "node:fs";
import { INTL_MEMBERS, intlLibraryText } from "../../src/compiler/intl-library.js";
import { SHARED_MODULES } from "./temporal-library.js";

const DIRECTORY = new URL("../../src/stdlib/intl/", import.meta.url);

/** The modules of `src/stdlib`. Not those of FormatJS, for which the rule of #8579 does not hold. */
export const INTL_MODULES: readonly string[] = [
  ...SHARED_MODULES,
  ...readdirSync(DIRECTORY).map((file) => `intl/${file.replace(/\.ts$/, "")}`),
];

/** The library. It replaces the global object's property `Intl` when it runs, as a library in a program does (#8373). */
export const linkedIntlLibrary = (members: readonly string[] = INTL_MEMBERS): string =>
  intlLibraryText(new Set(members));
