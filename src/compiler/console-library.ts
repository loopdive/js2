// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) The console library, `src/stdlib/console`: how node prints an object, and its format strings. The realm's own
 * console methods print primitive values and abort on the rest, so only a program that holds such an abort site gets the
 * library, with the kinds of objects its code can make.
 */
import type { MultiTypedAST } from "../checker/index.js";
import type { AbortSiteRow } from "../ir/control-flow/abort-bodies.js";
import { CONSOLE_ABORT_PREFIX } from "../ir/program/dynamic-console.js";
import type { RealmLibrary } from "../ir/realm-library/demand.js";
import { ownSources } from "../ir/realm-library/program-parts.js";
import { isNodeLibraryFile } from "../node-library/shipped-modules.js";
import { CONSOLE_METHODS } from "../shared/contracts/console-output.js";
import {
  CONSOLE_BINARIES,
  CONSOLE_COLLECTIONS,
  CONSOLE_DATES,
  CONSOLE_INSPECTION,
  CONSOLE_OUTPUT,
  CONSOLE_REGEXPS,
  CONSOLE_WRAPPERS,
} from "../stdlib/generated/console-library.js";
import { ts } from "../ts-api.js";
import { mayPrintObjects } from "./console-uses.js";
import type { SourceSupply } from "./realm-library-supply.js";

/** A node that spells one of `names` in code or in a text, which may be code of its own. */
const spells =
  (names: RegExp) =>
  (node: ts.Node): boolean =>
    ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)
      ? node.text.split(/\W+/).some((word) => names.test(word))
      : false;

const isWrapperClass = (node: ts.Expression): boolean => /^(Number|String|Boolean|Object)$/.test(node.getText());

/** `new Number(1)`, `Object(1)`, `class N extends Number {}`. */
const makesWrapper = (node: ts.Node): boolean =>
  ts.isNewExpression(node) || ts.isCallExpression(node)
    ? isWrapperClass(node.expression) && node.arguments?.length !== 0
    : ts.isExpressionWithTypeArguments(node) && isWrapperClass(node.expression);

/** Each optional part, by the nodes without one of which a program makes no object of its kinds. */
const PARTS: readonly (readonly [text: string, isNeededBy: (node: ts.Node) => boolean])[] = [
  [CONSOLE_COLLECTIONS, spells(/^(Map|Set)$/)],
  [CONSOLE_DATES, spells(/^Date$/)],
  [CONSOLE_REGEXPS, (node) => ts.isRegularExpressionLiteral(node) || spells(/^RegExp$/)(node)],
  [CONSOLE_BINARIES, spells(/^(.+Array|(Shared)?ArrayBuffer|DataView|TextEncoder)$/)],
  [CONSOLE_WRAPPERS, makesWrapper],
];

function holds(sources: readonly ts.SourceFile[], isSought: (node: ts.Node) => boolean): boolean {
  const visit = (node: ts.Node): boolean => isSought(node) || (ts.forEachChild(node, visit) ?? false);
  return sources.some(visit);
}

export const CONSOLE_LIBRARY: RealmLibrary = { name: "console", globals: [], members: CONSOLE_METHODS };

const libraryText = (parts: readonly string[]): string =>
  `${[CONSOLE_INSPECTION, ...parts, CONSOLE_OUTPUT].join("")}export {};\n`;

/** (#9263) The library with every part, for programs that are not known when it is compiled. */
export const WHOLE_CONSOLE = libraryText(PARTS.map(([text]) => text));

/** The library for an analysed program that was compiled to `sites`; undefined where that prints all it can print. */
export const consoleLibrary = (sites: readonly AbortSiteRow[], ast: MultiTypedAST): SourceSupply | undefined =>
  sites.some(({ detail }) => detail.startsWith(CONSOLE_ABORT_PREFIX)) ? consoleLibraryByTypes(ast) : undefined;

/** The same before the program is compiled: Node's library makes that too long to do it a second time. */
export const consoleLibraryAhead = (ast: MultiTypedAST): SourceSupply | undefined =>
  ast.sourceFiles.some(({ fileName }) => isNodeLibraryFile(fileName)) ? consoleLibraryByTypes(ast) : undefined;

function consoleLibraryByTypes({ sourceFiles, checker }: MultiTypedAST): SourceSupply | undefined {
  const sources = ownSources(sourceFiles).filter(({ fileName }) => !isNodeLibraryFile(fileName));
  if (!mayPrintObjects(sources, checker)) return undefined;
  const parts = PARTS.filter(([, isNeededBy]) => holds(sources, isNeededBy)).map(([text]) => text);
  return { library: CONSOLE_LIBRARY, kind: "source", text: libraryText(parts) };
}
