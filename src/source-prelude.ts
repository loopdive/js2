// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Inserts library text ahead of a program and puts the library's names in place of a built-in's. */
import { type CompilerSourceOriginSpan, PositionMap } from "./position-map.js";
import { ts } from "./ts-api.js";

export interface PreludeResult {
  /** The source with the prelude, or the input unchanged. */
  source: string;
  /** Output→input position map (identity when nothing was injected). */
  positionMap: PositionMap;
  /** True when the prelude was injected. */
  injected: boolean;
}

/** `text` in place of the source between two offsets. */
export interface Replacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export const withoutPrelude = (source: string): PreludeResult => ({
  source,
  positionMap: PositionMap.identity(),
  injected: false,
});

/** `source`, parsed as `sf`, with `replacements` made and `prelude` behind the directive prologue. */
export function withPrelude(
  source: string,
  sf: ts.SourceFile,
  prelude: string,
  origins: CompilerSourceOriginSpan[],
  replacements: readonly Replacement[],
): PreludeResult {
  const insertAt = directivePrologueEnd(sf);
  const inOrder = [...replacements].sort((a, b) => a.start - b.start);
  const positionMap = new PositionMap([
    {
      origStart: insertAt,
      origEnd: insertAt,
      newLength: prelude.length,
      compilerOrigins: origins,
    },
    ...inOrder.map(({ start, end, text }) => ({
      origStart: start,
      origEnd: end,
      newLength: text.length,
    })),
  ]);
  let output = source.slice(0, insertAt) + prelude;
  let position = insertAt;
  for (const { start, end, text } of inOrder) {
    output += source.slice(position, start) + text;
    position = end;
  }
  return {
    source: output + source.slice(position),
    positionMap,
    injected: true,
  };
}

/** `source` as the grammar of its file name reads it. */
export function parseSource(source: string, fileName: string): ts.SourceFile {
  const kind = /\.[cm]?jsx?$/.test(fileName)
    ? ts.ScriptKind.JSX
    : /x$/.test(fileName)
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS;
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
}

/** Whether `sf` declares a variable of one of these names, in any scope. */
export function declaresOneOf(sf: ts.SourceFile, names: ReadonlySet<string>): boolean {
  const visit = (node: ts.Node): boolean => {
    if (isDeclaration(node) && node.name !== undefined && ts.isIdentifier(node.name) && names.has(node.name.text))
      return true;
    return ts.forEachChild(node, visit) ?? false;
  };
  return visit(sf);
}

/** Whether `node` gives a variable its name. */
export const isDeclaration = (
  node: ts.Node,
): node is
  | ts.VariableDeclaration
  | ts.ParameterDeclaration
  | ts.BindingElement
  | ts.FunctionDeclaration
  | ts.ClassDeclaration
  | ts.ImportSpecifier
  | ts.ImportClause =>
  ts.isVariableDeclaration(node) ||
  ts.isParameter(node) ||
  ts.isBindingElement(node) ||
  ts.isFunctionDeclaration(node) ||
  ts.isClassDeclaration(node) ||
  ts.isImportSpecifier(node) ||
  ts.isImportClause(node);

/** Offset just past the leading directive prologue (`"use strict";`, …), so that no directive becomes an expression. */
function directivePrologueEnd(sf: ts.SourceFile): number {
  let end = 0;
  for (const statement of sf.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    end = statement.end;
  }
  return end;
}
