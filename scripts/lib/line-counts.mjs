// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/lib/line-counts.mjs — the two line measures of the size gates (#10761).
//
// Raw lines are what `wc -l` counts; the file ceiling and the baseline use them. Code lines are the measure of the
// layer budget: a line counts when it holds code. Blank lines, comments, and import and re-export statements do not
// count, because a budget in raw lines would reward deleting comments and would charge for splitting a file into
// modules, which the file and function ceilings ask for.

import ts from "typescript";

const TRIVIA = new Set([
  ts.SyntaxKind.WhitespaceTrivia,
  ts.SyntaxKind.NewLineTrivia,
  ts.SyntaxKind.SingleLineCommentTrivia,
  ts.SyntaxKind.MultiLineCommentTrivia,
  ts.SyntaxKind.ShebangTrivia,
  ts.SyntaxKind.ConflictMarkerTrivia,
]);

const isModuleEdge = (node) =>
  ts.isImportDeclaration(node) ||
  ts.isImportEqualsDeclaration(node) ||
  (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined);

/**
 * What the scanner cannot know without the parser: the offsets where a `}` continues a template and where a `/`
 * begins a regular expression, and the import statements, from their start to their end.
 */
function parserFacts(source) {
  const templateContinuations = new Set();
  const regularExpressions = new Set();
  const moduleEdges = new Map();
  const visit = (node) => {
    if (isModuleEdge(node)) {
      moduleEdges.set(node.getStart(source), node.end);
      return;
    }
    if (node.kind === ts.SyntaxKind.TemplateMiddle || node.kind === ts.SyntaxKind.TemplateTail) {
      templateContinuations.add(node.getStart(source));
    } else if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      regularExpressions.add(node.getStart(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { templateContinuations, regularExpressions, moduleEdges };
}

/** Number of newlines in `text`, as `wc -l` counts. */
export function rawLines(text) {
  let count = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) count++;
  return count;
}

/** Number of lines of `text` that hold code (see the header for what does not count). */
export function codeLines(fileName, text) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
  const { templateContinuations, regularExpressions, moduleEdges } = parserFacts(source);
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  const lineOf = (offset) => source.getLineAndCharacterOfPosition(offset).line;
  const lines = new Set();
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (TRIVIA.has(kind)) continue;
    const start = scanner.getTokenStart();
    const edgeEnd = moduleEdges.get(start);
    if (edgeEnd !== undefined) {
      scanner.resetTokenState(edgeEnd);
      continue;
    }
    if (templateContinuations.has(start)) scanner.reScanTemplateToken(false);
    else if (regularExpressions.has(start)) scanner.reScanSlashToken();
    const last = lineOf(scanner.getTokenEnd() - 1);
    for (let line = lineOf(start); line <= last; line++) lines.add(line);
  }
  return lines.size;
}
