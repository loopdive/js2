// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — src/stdlib/temporal, with src/stdlib/shared in front, as one JavaScript text, the form in which a program will hold it (#8341, "Several
// modules, one program"): the modules in dependency order, without types, imports and exports. #8373 brings the link step
// of the compiler; then this file goes away.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** The modules that every library uses. As in the lists of the libraries, a module stands after every module whose values it uses. */
export const SHARED_MODULES = [
  "shared/intrinsics",
  "shared/define-member",
  "shared/lists",
  "shared/ascii",
  "shared/get-option",
  "shared/mathematical",
] as const;

export const TEMPORAL_MODULES = [
  ...SHARED_MODULES,
  "temporal/slots",
  "temporal/create",
  "temporal/abstract-ops",
  "temporal/units",
  "temporal/rounding",
  "temporal/iso-format",
  "temporal/options",
  "temporal/time-duration",
  "temporal/time-record",
  "temporal/iso-calendar",
  "temporal/text-cursor",
  "temporal/duration-parse",
  "temporal/duration-record",
  "temporal/duration-balance",
  "temporal/duration-format",
  "temporal/iso-time-parse",
  "temporal/iso-annotations",
  "temporal/iso-parse",
  "temporal/calendar-id",
  "temporal/epoch",
  "temporal/time-zone",
  "temporal/to-temporal-time",
  "temporal/zoned-format",
  "temporal/calendar-fields",
  "temporal/to-partial-date",
  "temporal/calendar-date",
  "temporal/iso-date-time",
  "temporal/duration-relative",
  "temporal/zoned-arithmetic",
  "temporal/to-temporal-zoned-date-time",
  "temporal/relative-to",
  "temporal/duration-round",
  "temporal/duration",
  "temporal/plain-date-time",
  "temporal/zoned-date-time",
  "temporal/instant",
  "temporal/plain-time",
  "temporal/plain-year-month",
  "temporal/plain-month-day",
  "temporal/plain-date",
  "temporal/now",
  "temporal/legacy-date",
  "temporal/index",
] as const;

/** The file of a module, which is named by its path below src/stdlib. */
export function moduleFile(name: string): string {
  return fileURLToPath(new URL(`../../src/stdlib/${name}.ts`, import.meta.url));
}

/** The JavaScript of one module, its top-level names now names of the joined program. */
export function linkedModule(name: string): string {
  const source = readFileSync(moduleFile(name), "utf8");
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
