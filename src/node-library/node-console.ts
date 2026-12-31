// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10768) Whether a program needs Node's `console` in place of js2's own, which has the methods for lines of text. */
import { ts } from "../ts-api.js";
import { globalMember, globalObjectNames } from "./global-object.js";
import type { NodeImport } from "./module-files.js";
import { CONSOLE, isAssignment, isMemberName } from "./module-names.js";

/** What js2's own lacks. The last three are the inspector's: Node's answers undefined, where js2's own ends the program. */
const FURTHER: ReadonlySet<string> = new Set([
  ..."Console clear count countReset dir dirxml group groupCollapsed groupEnd table time timeEnd timeLog trace".split(
    " ",
  ),
  ..."profile profileEnd timeStamp".split(" "),
]);
/** Calls on any object that say enough where the program hands its console on. Maps have `clear`, loggers `trace`. */
const FURTHER_CALL = /\.\s*(?:countReset|dirxml|group|groupCollapsed|groupEnd|table|timeEnd|timeLog)\s*\(/;

type Reading = "further" | "passed" | "replaced";

/** What becomes of the console that `node` is, undefined where js2's own is enough. */
function readingOf(node: ts.Node): Reading | undefined {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)) return readingOf(parent);
  if (ts.isTypeOfExpression(parent)) return undefined;
  if (isAssignment(parent) && parent.left === node) return "replaced";
  if (ts.isPropertyAccessExpression(parent)) return FURTHER.has(parent.name.text) ? "further" : undefined;
  if (ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) {
    const { elements } = parent.name;
    if (elements.some((element) => FURTHER.has((element.propertyName ?? element.name).getText()))) return "further";
    return elements.some(({ dotDotDotToken }) => dotDotDotToken) ? "passed" : undefined;
  }
  return "passed";
}

function readingsIn(source: ts.SourceFile): ReadonlySet<Reading | undefined> {
  const readings = new Set<Reading | undefined>();
  const globalObject = globalObjectNames(source);
  const visit = (node: ts.Node): void => {
    const isRead = ts.isIdentifier(node) && node.text === CONSOLE && !isMemberName(node);
    if (isRead || globalMember(node, globalObject) === CONSOLE) readings.add(readingOf(node));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return readings;
}

/**
 * `imports` without the global `console` where js2's own is enough for all files. One indents what every file prints
 * (`console.group`), so that they all have the same. A program that puts its own in place keeps it.
 */
export function withConsoleAsNeeded<Import extends NodeImport>(
  imports: readonly Import[],
  texts: readonly string[],
): readonly Import[] {
  const ofConsole = imports.filter(({ id, typeOnly }) => id === CONSOLE && !typeOnly);
  const globals = ofConsole.filter(({ place }) => typeof place === "string");
  const readings = new Set(
    [...new Set(globals.map(({ source }) => source))].flatMap((source) => [...readingsIn(source)]),
  );
  const needsNodes =
    ofConsole.length > globals.length ||
    readings.has("further") ||
    (readings.has("passed") && texts.some((text) => FURTHER_CALL.test(text)));
  return needsNodes && !readings.has("replaced")
    ? imports
    : imports.filter(({ id, place }) => id !== CONSOLE || typeof place !== "string");
}
