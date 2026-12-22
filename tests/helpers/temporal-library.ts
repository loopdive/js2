// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — src/stdlib/temporal as one JavaScript text, the form in which a program will hold it (#8341, "Several
// modules, one program"): the modules in dependency order, without types, imports and exports. #8373 brings the link step
// of the compiler; then this file goes away.
import { readFileSync } from "node:fs";
import ts from "typescript";

/** A module stands after every module whose values it uses. */
export const TEMPORAL_MODULES = [
  "slots",
  "mathematical",
  "abstract-ops",
  "units",
  "rounding",
  "iso-format",
  "options",
  "time-duration",
  "duration-record",
  "time-record",
  "iso-calendar",
  "text-cursor",
  "iso-parse",
  "duration-parse",
  "calendar-id",
  "epoch",
  "time-zone",
  "duration",
  "plain-date-time",
  "zoned-date-time",
  "plain-time",
  "index",
] as const;

/** The JavaScript of one module, its top-level names now names of the joined program. */
function linkedModule(name: string): string {
  const source = readFileSync(new URL(`../../src/stdlib/temporal/${name}.ts`, import.meta.url), "utf8");
  const options = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true };
  const { outputText } = ts.transpileModule(source, { compilerOptions: options });
  return outputText
    .replace(/^import [^;]*;\n/gm, "")
    .replace(/^export \{\};\n/gm, "")
    .replace(/^export /gm, "");
}

/** The library up to and including `last`; the whole library declares the binding `Temporal`. */
export function linkedTemporalLibrary(last: (typeof TEMPORAL_MODULES)[number] = "index"): string {
  const count = TEMPORAL_MODULES.indexOf(last) + 1;
  return TEMPORAL_MODULES.slice(0, count).map(linkedModule).join("");
}
