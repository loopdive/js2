// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Inserts library text ahead of a program and puts the library's names in place of a built-in's. */
import { PositionMap, type CompilerSourceOriginSpan } from "./position-map.js";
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
    { origStart: insertAt, origEnd: insertAt, newLength: prelude.length, compilerOrigins: origins },
    ...inOrder.map(({ start, end, text }) => ({ origStart: start, origEnd: end, newLength: text.length })),
  ]);
  let output = source.slice(0, insertAt) + prelude;
  let position = insertAt;
  for (const { start, end, text } of inOrder) {
    output += source.slice(position, start) + text;
    position = end;
  }
  return { source: output + source.slice(position), positionMap, injected: true };
}

/** Offset just past the leading directive prologue (`"use strict";`, …), so that no directive becomes an expression. */
function directivePrologueEnd(sf: ts.SourceFile): number {
  let end = 0;
  for (const statement of sf.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    end = statement.end;
  }
  return end;
}
