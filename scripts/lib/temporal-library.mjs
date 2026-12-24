// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — src/stdlib/temporal as one JavaScript text, the form in which a realm library joins a program (#8373): the
// modules in dependency order, without types, imports and exports.
import { readFileSync } from "node:fs";
import ts from "typescript";

/** A module stands after every module whose values it uses. */
export const TEMPORAL_MODULES = [
  "intrinsics",
  "lists",
  "ascii",
  "slots",
  "create",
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
];

/** The TypeScript of one module, its top-level names now names of the joined program. */
const linkedModule = (name) =>
  readFileSync(new URL(`../../src/stdlib/temporal/${name}.ts`, import.meta.url), "utf8")
    .replace(/^import [^;]*;\n/gm, "")
    .replace(/^export /gm, "");

/** The library, which declares the binding `Temporal`. */
export function linkedTemporalLibrary() {
  const compilerOptions = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true };
  return ts.transpileModule(TEMPORAL_MODULES.map(linkedModule).join(""), { compilerOptions }).outputText;
}
