// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10798) Globals that js2 has of its own, in part, and Node's library in full. */
import { ts } from "../../ts-api.js";
import { allGlobalReads } from "./global-reads.js";
import type { NodeImport } from "./module-files.js";
import { isAssignment } from "./module-names.js";

/**
 * `imports`, where those that stand for globals of the module `id` are left out unless the program needs Node's. `decide`
 * gets these, and whether a file imports the module by its name.
 */
export function globalsAsNeeded<Import extends NodeImport>(
  imports: readonly Import[],
  id: string,
  decide: (globals: readonly Import[], isImported: boolean) => boolean,
): readonly Import[] {
  const isGlobal = (taking: Import): boolean => taking.id === id && typeof taking.place === "string";
  const globals = imports.filter(isGlobal);
  if (globals.length === 0) return imports;
  const isImported = imports.some((taking) => taking.id === id && !isGlobal(taking) && !taking.typeOnly);
  return decide(globals, isImported) ? imports : imports.filter((taking) => !isGlobal(taking));
}

/** Whether `node` only asks whether there is such a global, or puts another in its place. */
function isNoUse(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return isNoUse(parent);
  return ts.isTypeOfExpression(parent) || (isAssignment(parent) && parent.left === node);
}

type Reading = "further" | "passed" | "replaced";

/** What becomes of the global object that `node` is, undefined where its members beside `further` are enough. */
function readingOf(node: ts.Node, further: ReadonlySet<string>): Reading | undefined {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)) return readingOf(parent, further);
  if (ts.isTypeOfExpression(parent)) return undefined;
  if (isAssignment(parent) && parent.left === node) return "replaced";
  if (ts.isPropertyAccessExpression(parent)) return further.has(parent.name.text) ? "further" : undefined;
  if (ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) {
    const { elements } = parent.name;
    if (elements.some((element) => further.has((element.propertyName ?? element.name).getText()))) return "further";
    return elements.some(({ dotDotDotToken }) => dotDotDotToken) ? "passed" : undefined;
  }
  return "passed";
}

/**
 * Whether a program needs Node's object for the global `name`, of whose members js2's own lacks `further`.
 * `namesFurther` says whether its texts read one of an object that they got it as. A program that puts its own in
 * place keeps it.
 */
export function needsObject(
  name: string,
  further: ReadonlySet<string>,
  globals: readonly NodeImport[],
  isImported: boolean,
  namesFurther: () => boolean,
): boolean {
  const sources = new Set(globals.map(({ source }) => source));
  const reads = [...sources].flatMap((source) => allGlobalReads(source, name));
  const readings = new Set(reads.map((read) => readingOf(read, further)));
  if (readings.has("replaced")) return false;
  return isImported || readings.has("further") || (readings.has("passed") && namesFurther());
}

/** Whether `taking` stands for one of the `classes` that js2 lacks, and its file uses it. */
export const needsClass = (
  { source, names, ofGlobalObject = names[0]! }: NodeImport,
  classes: ReadonlySet<string>,
): boolean => classes.has(ofGlobalObject) && allGlobalReads(source, ofGlobalObject).some((read) => !isNoUse(read));
