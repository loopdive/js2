// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) The console library, `src/stdlib/console`: how node prints an object, and its format strings. The realm's own
 * console methods print primitive values and abort on the rest, so only a program that can reach such an abort site gets
 * the library, with the kinds of objects its code can make. The library takes most of such a program's compile time.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { CONSOLE_ABORT_PREFIX } from "../ir/program/dynamic-console.js";
import type { RealmLibrary } from "../ir/realm-library/demand.js";
import { ownSources } from "../ir/realm-library/program-parts.js";
import { isNodeLibraryFile, LIBRARY_FILE } from "../shared/contracts/node-library-files.js";
import { CONSOLE_METHODS } from "../shared/contracts/console-output.js";
import {
  CONSOLE_BINARIES,
  CONSOLE_COLLECTIONS,
  CONSOLE_CUSTOM_TEXTS,
  CONSOLE_DATES,
  CONSOLE_INSPECTION,
  CONSOLE_OUTPUT,
  CONSOLE_REGEXPS,
  CONSOLE_WRAPPERS,
} from "../stdlib/generated/console-library.js";
import { ts } from "../ts-api.js";
import { mayPrintObjects, printObjects } from "./console-uses.js";
import type { SourceSupply } from "./realm-library-supply.js";

/**
 * From how many characters on a program is compiled with the library at once, unless the first compile may be kept. The
 * first compile takes about 70 s for a megabyte of code, the library about half a megabyte of the binary.
 */
const LARGE_PROGRAM = 250_000;

/**
 * The console aborts of a compile without the library. It is only kept if the program runs to its end while compiling,
 * where such an abort would have stopped it. A program that starts later, exports something or prints objects cannot do
 * that: its compile ends at the first abort.
 */
export class ConsoleAborts {
  /**
   * (#9942) Whether to try the compile without the library at all. In a large program some value of unknown type almost always reaches the
   * console, and to learn that takes a large part of a compile. If none does, the library is in the binary for nothing.
   */
  readonly trialPays: boolean;
  /** Whether the compile has met one. */
  met = false;
  readonly #mayBeKept: boolean;

  constructor({ sourceFiles, checker, entryFile }: MultiTypedAST, startsLater: boolean) {
    const own = ownSources(sourceFiles);
    const exported = checker.getSymbolAtLocation(entryFile)?.exports?.size;
    this.#mayBeKept = !startsLater && !exported && !printObjects(own, checker);
    const size = own.reduce((sum, { isDeclarationFile, text }) => sum + (isDeclarationFile ? 0 : text.length), 0);
    this.trialPays = this.#mayBeKept || size < LARGE_PROGRAM;
  }

  /** Answers whether `reason` is that of a console abort, and ends a compile that cannot be kept. */
  readonly meet = (reason: string): boolean => {
    if (!reason.startsWith(CONSOLE_ABORT_PREFIX)) return false;
    this.met = true;
    if (this.#mayBeKept) return true;
    throw new Error("the program needs the console library");
  };
}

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

/** `Symbol.for(name)`: only a name that the code spells tells that it is not Node's `nodejs.util.inspect.custom`. */
const mayMakeAnySymbol = (node: ts.Node): boolean => {
  if (!(ts.isIdentifier(node) || ts.isStringLiteralLike(node)) || node.text !== "for") return false;
  const { parent: access } = node;
  const [name] =
    ts.isCallExpression(access.parent) && access.parent.expression === access ? access.parent.arguments : [];
  return name === undefined || !ts.isStringLiteralLike(name);
};

/** Each optional part, by the nodes without one of which a program makes no object of its kinds. */
export const CONSOLE_PARTS: readonly (readonly [text: string, isNeededBy: (node: ts.Node) => boolean])[] = [
  [CONSOLE_COLLECTIONS, spells(/^(Map|Set)$/)],
  [CONSOLE_DATES, spells(/^Date$/)],
  [CONSOLE_REGEXPS, (node) => ts.isRegularExpressionLiteral(node) || spells(/^RegExp$/)(node)],
  [CONSOLE_BINARIES, spells(/^(.+Array|(Shared)?ArrayBuffer|DataView|TextEncoder)$/)],
  [CONSOLE_WRAPPERS, makesWrapper],
  [CONSOLE_CUSTOM_TEXTS, (node) => mayMakeAnySymbol(node) || spells(/^inspect$/)(node)],
];

function holds(sources: readonly ts.SourceFile[], isSought: (node: ts.Node) => boolean): boolean {
  const visit = (node: ts.Node): boolean => isSought(node) || (ts.forEachChild(node, visit) ?? false);
  return sources.some(visit);
}

export const CONSOLE_LIBRARY: RealmLibrary = {
  name: "console",
  globals: [],
  members: CONSOLE_METHODS,
  holder: "console",
};

const METHODS = CONSOLE_METHODS.map((name) => `console.${name}`);

const libraryText = (parts: readonly string[]): string =>
  `${[CONSOLE_INSPECTION, ...parts, CONSOLE_OUTPUT].join("")}export {};\n`;

/** (#9263) The library with every part, for programs that are not known when it is compiled. */
export const WHOLE_CONSOLE = libraryText(CONSOLE_PARTS.map(([text]) => text));

/** The library with `parts` of the optional ones. */
export const consoleWith = (parts: readonly string[]): SourceSupply => ({
  library: CONSOLE_LIBRARY,
  kind: "source",
  text: libraryText(parts),
  inner: METHODS,
});

/** Whether the program holds Node's library, which makes a compile too long to try it without the console library. */
export const holdsNodeLibrary = ({ sourceFiles }: MultiTypedAST): boolean =>
  sourceFiles.some(({ fileName }) => fileName === LIBRARY_FILE);

/** The library for an analysed program; undefined where its text prints no object. */
export function consoleLibrary(ast: MultiTypedAST): SourceSupply | undefined {
  const sources = ownSources(ast.sourceFiles).filter(({ fileName }) => !isNodeLibraryFile(fileName));
  if (!mayPrintObjects(sources, ast.checker)) return undefined;
  // Classes of Node's library give their own texts.
  const isGiven = (text: string): boolean => text === CONSOLE_CUSTOM_TEXTS && holdsNodeLibrary(ast);
  return consoleWith(
    CONSOLE_PARTS.filter(([text, isNeededBy]) => isGiven(text) || holds(sources, isNeededBy)).map(([text]) => text),
  );
}
