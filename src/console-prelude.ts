// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) `console.log` of objects in the ordinary pipeline, as a source prelude: the console library that the Prepared
 * pipeline links (`stdlib/console`, with the modules of `stdlib/console/ordinary`) stands in front of the program, and
 * each call of a console method prints the one text that the library makes of its arguments.
 */
import { isTested, mayPrintObjects } from "./compiler/console-uses.js";
import type { CompilerSourceOriginSpan } from "./position-map.js";
import { CONSOLE_METHOD_NAMES } from "./shared/contracts/console-output.js";
import { type PreludeResult, type Replacement, withPrelude, withoutPrelude } from "./source-prelude.js";
import { ORDINARY_CONSOLE } from "./stdlib/generated/console-library.js";
import type { CompileTargetProfile } from "./target-profile.js";
import { ts } from "./ts-api.js";

const FORMAT = "__js2wasm_console_format";
const PRELUDE = `\nconst ${FORMAT} = (() => {\n${ORDINARY_CONSOLE}return format;\n})();\n`;
const ORIGINS: CompilerSourceOriginSpan[] = [
  { start: 1, end: PRELUDE.length - 1, origin: { producer: "console-prelude", role: "console-format" } },
];

/** What the library calls by name: a file that declares one of these has its own. */
const LIBRARY_GLOBALS = new Set(["Array", "Error", "Map", "Number", "Object", "Set", "String", "JSON", "console"]);

/** Whether `sources` need the prelude: they may print an object, and the console and the library's globals are the realm's. */
export function needsConsolePrelude(
  { backend, environment }: Pick<CompileTargetProfile, "backend" | "environment">,
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
): boolean {
  if (backend !== "wasmgc" || (environment !== "none" && environment !== "wasi")) return false;
  const own = sources.filter(({ fileName }) => !fileName.includes("/node_modules/"));
  return mayPrintObjects(own, checker) && !own.some(replacesGlobals);
}

export function applyConsolePrelude(source: string, fileName: string): PreludeResult {
  if (!source.includes("console")) return withoutPrelude(source);
  const kind = /\.[cm]?jsx?$/.test(fileName)
    ? ts.ScriptKind.JSX
    : /x$/.test(fileName)
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const replacements = replacesGlobals(sf) ? [] : printedArguments(sf);
  return replacements.length === 0 ? withoutPrelude(source) : withPrelude(source, sf, PRELUDE, ORIGINS, replacements);
}

export const applyConsolePreludeToFiles = (files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([name, source]) => [name, applyConsolePrelude(source, name).source]));

/** `console.log` and its like. */
const isConsoleMethod = (node: ts.Node): node is ts.PropertyAccessExpression =>
  ts.isPropertyAccessExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "console" &&
  CONSOLE_METHOD_NAMES.has(node.name.text);

/** Whether `sf` declares one of the library's globals or gives the console a method of its own. */
function replacesGlobals(sf: ts.SourceFile): boolean {
  const visit = (node: ts.Node): boolean => {
    const { name } = node as ts.NamedDeclaration;
    if (name !== undefined && ts.isIdentifier(name) && LIBRARY_GLOBALS.has(name.text) && declaresVariable(node))
      return true;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      if (isConsoleMethod(node.left)) return true;
    return ts.forEachChild(node, visit) ?? false;
  };
  return visit(sf);
}

const declaresVariable = (node: ts.Node): boolean =>
  ts.isVariableDeclaration(node) ||
  ts.isParameter(node) ||
  ts.isBindingElement(node) ||
  ts.isFunctionDeclaration(node) ||
  ts.isClassDeclaration(node) ||
  ts.isImportSpecifier(node) ||
  ts.isImportClause(node);

/** Hands the arguments of each console call to the library, and a method that is a value a function that does so. */
function printedArguments(sf: ts.SourceFile): Replacement[] {
  const replacements: Replacement[] = [];
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!isConsoleMethod(node) || isTested(node)) return;
    const call = node.parent;
    if (ts.isCallExpression(call) && call.expression === node) {
      const { pos, end, length } = call.arguments;
      if (length === 0) return;
      replacements.push({ start: pos, end: pos, text: `${FORMAT}([` }, { start: end, end, text: "])" });
    } else {
      // The ordinary pipeline has no rest parameter in a callback.
      const text = `(function () { ${node.getText(sf)}(${FORMAT}(Array.from(arguments))); })`;
      replacements.push({ start: node.getStart(sf), end: node.end, text });
    }
  };
  visit(sf);
  return replacements;
}
