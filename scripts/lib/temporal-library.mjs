// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — src/stdlib/temporal as one JavaScript text, the form in which a program will hold it (#8341, "Several
// modules, one program"): the modules in dependency order, those of src/stdlib/shared first, without types, imports and
// exports.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** The modules that every library uses. Here and in the lists below, a module stands after those whose values it uses. */
export const SHARED_MODULES = [
  "shared/intrinsics",
  "shared/define-member",
  "shared/lists",
  "shared/ascii",
  "shared/get-option",
  "shared/mathematical",
  "shared/table",
];

export const TEMPORAL_MODULES = [
  ...SHARED_MODULES,
  "temporal/intrinsics",
  "temporal/slots",
  "temporal/create",
  "temporal/abstract-ops",
  "temporal/units",
  "temporal/rounding",
  "temporal/iso-format",
  "temporal/month-code",
  "temporal/options",
  "temporal/time-duration",
  "temporal/time-record",
  "temporal/iso-calendar",
  "temporal/calendars/calendar-system",
  "temporal/calendars/eras",
  "temporal/calendars/solar-calendars",
  "temporal/calendars/hebrew-calendar",
  "temporal/calendars/umalqura-table",
  "temporal/calendars/islamic-calendars",
  "temporal/calendars/lunisolar-tables",
  "temporal/calendars/lunisolar-calendars",
  "temporal/calendars/registry",
  "temporal/calendars/arithmetic",
  "temporal/calendars/resolution",
  "temporal/calendar-getters",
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
  "temporal/time-zone-data",
  "temporal/named-time-zone",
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
  "temporal/global",
];

/** The file of a module, which is named by its path below src/stdlib. */
export function moduleFile(name) {
  return fileURLToPath(new URL(`../../src/stdlib/${name}.ts`, import.meta.url));
}

/** The JavaScript of one module, its top-level names now names of the joined program. */
export function linkedModule(name) {
  const source = readFileSync(moduleFile(name), "utf8");
  const options = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true };
  const { outputText } = ts.transpileModule(source, { compilerOptions: options });
  return outputText
    .replace(/^import [^;]*;\n/gm, "")
    .replace(/^export \{\};\n/gm, "")
    .replace(/^export /gm, "");
}

/** How often each name stands in `node`. */
function countNames(node, counts = new Map()) {
  if (ts.isIdentifier(node)) counts.set(node.text, (counts.get(node.text) ?? 0) + 1);
  ts.forEachChild(node, (child) => void countNames(child, counts));
  return counts;
}

/**
 * (#9482) `text` without the functions that nothing in it names, such as a shared one that only another library uses. The
 * types proven for a library are those of the code that can run, so a function that never does may not fit them.
 */
export function withoutUnusedFunctions(text) {
  const { statements } = ts.createSourceFile("library.js", text, ts.ScriptTarget.ESNext);
  const counts = new Map();
  for (const statement of statements) countNames(statement, counts);
  const used = statements.filter((each) => !ts.isFunctionDeclaration(each) || counts.get(each.name.text) > 1);
  if (used.length === statements.length) return text;
  return withoutUnusedFunctions(used.map((each) => text.slice(each.pos, each.end)).join(""));
}

const linkedLibrary = (modules) => withoutUnusedFunctions(modules.map(linkedModule).join(""));

/** The module that makes the binding `Temporal` a global. */
const GLOBAL = "temporal/global";

/** The library, which declares the binding `Temporal`. */
export function linkedTemporalLibrary() {
  return linkedLibrary(TEMPORAL_MODULES.filter((name) => name !== GLOBAL));
}

/** The library as a program takes it: a script that defines the global `Temporal`. */
export const temporalGlobalLibrary = () => linkedLibrary(TEMPORAL_MODULES);
