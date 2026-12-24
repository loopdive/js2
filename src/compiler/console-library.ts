// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) The console library, `src/stdlib/console`: how node prints an object, and its format strings. The realm's own
 * console methods print primitive values and abort on the rest, so only a program that holds such an abort site gets the
 * library, with the kinds of objects its code can make.
 */
import type { MultiTypedAST } from "../checker/index.js";
import type { AbortSiteRow } from "../ir/control-flow/abort-bodies.js";
import { CONSOLE_ABORT_PREFIX } from "../ir/program/dynamic-console.js";
import { ownSources } from "../ir/realm-library/program-parts.js";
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
import type { RealmLibrarySupply } from "./realm-library-supply.js";

/** Whether an analysed program, compiled to `sites`, may print what the realm's own console methods do not. */
export const needsConsoleLibrary = (sites: readonly AbortSiteRow[], { sourceFiles, checker }: MultiTypedAST): boolean =>
  sites.some(({ detail }) => detail.startsWith(CONSOLE_ABORT_PREFIX)) &&
  mayPrintObjects(ownSources(sourceFiles), checker);

/** Each optional part, by the names without which a program makes no object of its kinds. */
const PARTS: readonly (readonly [string, RegExp])[] = [
  [CONSOLE_COLLECTIONS, /^(Map|Set)$/],
  [CONSOLE_DATES, /^Date$/],
  [CONSOLE_REGEXPS, /^RegExp$/],
  [CONSOLE_BINARIES, /^(.+Array|(Shared)?ArrayBuffer|DataView|TextEncoder)$/],
];

/** The names in the code of `sources`, also as strings. A RegExp literal names `RegExp`, a wrapper's making `new Object`. */
function namesIn(sources: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) names.add(node.text);
    else if (ts.isRegularExpressionLiteral(node)) names.add("RegExp");
    else if (makesWrapper(node)) names.add("new Object");
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return names;
}

/** `new Number(1)`, `Object(1)`. */
const makesWrapper = (node: ts.Node): boolean =>
  ((ts.isNewExpression(node) && /^(Number|String|Boolean|Object)$/.test(node.expression.getText())) ||
    (ts.isCallExpression(node) && node.expression.getText() === "Object")) &&
  node.arguments?.length !== 0;

/** The library for the program of `sources`. */
export function consoleLibrary(sources: readonly ts.SourceFile[]): RealmLibrarySupply {
  const names = namesIn(ownSources(sources));
  const parts = PARTS.filter(([, name]) => [...names].some((used) => name.test(used))).map(([text]) => text);
  if (names.has("new Object")) parts.push(CONSOLE_WRAPPERS);
  return {
    library: { name: "console", globals: [], members: CONSOLE_METHODS },
    kind: "source",
    text: `${[CONSOLE_INSPECTION, ...parts, CONSOLE_OUTPUT].join("")}export {};\n`,
  };
}
