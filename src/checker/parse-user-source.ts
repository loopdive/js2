// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import { declareElementLocals } from "./element-locals.js";
import { parseMisreadSyntax } from "./misread-syntax.js";
import { unwrapParenthesizedCallees } from "./parenthesized-callees.js";
import { separateRepeatedVariables } from "./repeated-variables.js";

/** What a parse keeps on a source file and `ts` does not declare. */
interface ParsedModule {
  readonly externalModuleIndicator?: unknown;
  readonly parseDiagnostics?: readonly ts.Diagnostic[];
}

/** Whether the parser met an error inside `node`: it marks the node it finished next. */
const hasParseError = (node: ts.Node): boolean =>
  (node.flags & ts.NodeFlags.ThisNodeHasError) !== 0 || ts.forEachChild(node, hasParseError) === true;

/**
 * (#9062) Puts the `await`s of a module that no function body or field initializer holds in the await context. The
 * second parse misses those in the name of a method or accessor, and TypeScript then reports them as misplaced.
 */
function allowTopLevelAwait(node: ts.Node): void {
  if (ts.isAwaitExpression(node)) Object.assign(node, { flags: node.flags | ts.NodeFlags.AwaitContext });
  if (ts.isClassStaticBlockDeclaration(node)) return;
  if (ts.isFunctionLike(node) || ts.isPropertyDeclaration(node)) {
    if (node.name && ts.isComputedPropertyName(node.name)) allowTopLevelAwait(node.name);
  } else ts.forEachChild(node, allowTopLevelAwait);
}

/**
 * The parse of a user source with each statement once. (#8722) TypeScript parses a module again from its first
 * top-level `await`; where its first parse cut the text into other statements (`await {}; f();`), it appends those that
 * the second parse has already covered. (#9062) It may keep errors of the first parse too, which then mark no node.
 */
export function parseUserSource(...args: Parameters<typeof ts.createSourceFile>): ts.SourceFile {
  const source = parseMisreadSyntax(...args);
  let end = 0;
  const statements = source.statements.filter((statement) => {
    if (statement.pos < end) return false;
    end = statement.end;
    return true;
  });
  if (statements.length < source.statements.length)
    Object.assign(source, { statements: ts.setTextRange(ts.factory.createNodeArray(statements), source.statements) });
  const { externalModuleIndicator, parseDiagnostics } = source as ParsedModule;
  if (externalModuleIndicator && source.text.includes("await")) {
    if (parseDiagnostics?.length && !hasParseError(source)) Object.assign(source, { parseDiagnostics: [] });
    allowTopLevelAwait(source);
  }
  unwrapParenthesizedCallees(source);
  separateRepeatedVariables(source);
  declareElementLocals(source);
  return source;
}

/** TypeScript's own test of a parse whose caller gives none, which `ts` does not declare. */
const { isFileProbablyExternalModule } = ts as unknown as {
  isFileProbablyExternalModule(file: ts.SourceFile): ts.Node | undefined;
};

/** The options that parse a file as a Module where neither an import nor an export makes it one. */
export function asModule(options: ts.ScriptTarget | ts.CreateSourceFileOptions): ts.CreateSourceFileOptions {
  const given = typeof options === "object" ? options : { languageVersion: options };
  return {
    ...given,
    setExternalModuleIndicator(file) {
      // A parse by a bare language version (`withoutTypeHints`) keeps the export or import that makes the file a Module.
      if (given.setExternalModuleIndicator) given.setExternalModuleIndicator(file);
      else Object.assign(file, { externalModuleIndicator: isFileProbablyExternalModule(file) });
      Object.assign(file, {
        externalModuleIndicator: (file as ParsedModule).externalModuleIndicator ?? true,
      });
    },
  };
}
