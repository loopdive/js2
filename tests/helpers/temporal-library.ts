// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — src/stdlib/temporal as one JavaScript text, the form in which a program will hold it (#8341, "Several
// modules, one program"): the modules in dependency order, without types, imports and exports. #8373 brings the link step
// of the compiler; then this file goes away.
import { readFileSync } from "node:fs";
import ts from "typescript";

/** A module stands after every module whose values it uses. */
export const TEMPORAL_MODULES = [
  "intrinsics",
  "define-member",
  "lists",
  "ascii",
  "slots",
  "create",
  "get-option",
  "mathematical",
  "abstract-ops",
  "units",
  "rounding",
  "iso-format",
  "options",
  "time-duration",
  "time-record",
  "iso-calendar",
  "text-cursor",
  "duration-parse",
  "duration-record",
  "duration-balance",
  "duration-format",
  "iso-time-parse",
  "iso-annotations",
  "iso-parse",
  "calendar-id",
  "epoch",
  "time-zone",
  "to-temporal-time",
  "zoned-format",
  "calendar-fields",
  "to-partial-date",
  "calendar-date",
  "iso-date-time",
  "duration-relative",
  "zoned-arithmetic",
  "to-temporal-zoned-date-time",
  "relative-to",
  "duration-round",
  "duration",
  "plain-date-time",
  "zoned-date-time",
  "instant",
  "plain-time",
  "plain-year-month",
  "plain-month-day",
  "plain-date",
  "now",
  "legacy-date",
  "index",
] as const;

/** The JavaScript of one module, its top-level names now names of the joined program. */
export function linkedModule(name: string): string {
  const source = readFileSync(new URL(`../../src/stdlib/temporal/${name}.ts`, import.meta.url), "utf8");
  const options = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true };
  const { outputText } = ts.transpileModule(source, { compilerOptions: options });
  return outputText
    .replace(/^import [^;]*;\n/gm, "")
    .replace(/^export \{\};\n/gm, "")
    .replace(/^export /gm, "");
}

/** The library, which declares the binding `Temporal`. */
export function linkedTemporalLibrary(): string {
  return TEMPORAL_MODULES.map(linkedModule).join("");
}
