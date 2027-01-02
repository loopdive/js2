// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10798) Globals that js2 has of its own, in part, and Node's library in full. */
import { ts } from "../ts-api.js";
import { usesFurther } from "./further-use.js";
import { allGlobalReads } from "./global-reads.js";
import type { NodeImport } from "./module-files.js";
import { isAssignment } from "./module-names.js";

/** The global that `taking` stands for, by its bare name or as a property of the global object. */
const globalOf = ({ names, ofGlobalObject = names[0]! }: NodeImport): string => ofGlobalObject;

/**
 * `imports`, where those that stand for globals of the module `id` are left out unless the program needs Node's. `decide`
 * gets these, and whether a file imports the module by its name. Where the module has further globals, `names` are those
 * meant.
 */
export function globalsAsNeeded<Import extends NodeImport>(
  imports: readonly Import[],
  id: string,
  decide: (globals: readonly Import[], isImported: boolean) => boolean,
  names?: ReadonlySet<string>,
): readonly Import[] {
  const isGlobal = (taking: Import): boolean =>
    taking.id === id && typeof taking.place === "string" && names?.has(globalOf(taking)) !== false;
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

/** Whether `node` is the object itself on its way elsewhere, where a name for it may be lost. */
const isHandedOn = (node: ts.Node): boolean => !isNoUse(node) && !ts.isPropertyAccessExpression(node.parent);

/**
 * Whether a program of `texts` needs Node's object for the global `name`, of whose members js2's own lacks `further`.
 * Where it hands the object on, a text that fits `furtherCall` is enough. A program that puts its own in place keeps it.
 */
export function needsObject(
  name: string,
  further: ReadonlySet<string>,
  globals: readonly NodeImport[],
  isImported: boolean,
  texts: readonly string[],
  furtherCall: RegExp,
): boolean {
  const sources = new Set(globals.map(({ source }) => source));
  const reads = [...sources].flatMap((source) => allGlobalReads(source, name));
  if (reads.some(({ parent }) => isAssignment(parent) && reads.includes(parent.left))) return false;
  return (
    isImported ||
    (reads.some(isHandedOn) && texts.some((text) => furtherCall.test(text))) ||
    usesFurther(reads, further, texts)
  );
}

/** Whether `taking` stands for one of the `classes` that js2 lacks, and its file uses it. */
export const needsClass = (taking: NodeImport, classes: ReadonlySet<string>): boolean =>
  classes.has(globalOf(taking)) && allGlobalReads(taking.source, globalOf(taking)).some((read) => !isNoUse(read));
