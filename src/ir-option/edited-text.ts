// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9194) The way back from a place in a text the compiler edited to the user's text. Lines and columns count from 1. */
import { applyDefineSubstitutionsWithMap } from "../compiler/define-substitution.js";
import type { CompileError } from "../index.js";
import { lineStarts } from "../ir/program/source-map-position.js";
import { PositionMap, type SourceEdit } from "../position-map.js";
import { ts } from "../ts-api.js";

/** A place in a program; without a line it is the file's. */
export type Place = Partial<Pick<CompileError, "file" | "line" | "column">>;

export type TextEdit = readonly [start: number, end: number, text: string];

export interface EditedText {
  readonly text: string;
  /** Without edits every place is its own. */
  readonly locate?: <Row extends Place>(row: Row) => Row;
}

function locator(original: string, text: string, positions: PositionMap): EditedText["locate"] {
  if (positions.isIdentity) return undefined;
  // TypeScript reads only the text and keeps the line starts it computes.
  const to = { text: original } as ts.SourceFileLike;
  let starts: readonly number[] | undefined;
  return (row) => {
    if (!row.line) return row;
    starts ??= lineStarts(text);
    // (#9571) The compiler can have put code of its own in a line, which is then longer than here.
    const lineEnd = (starts[row.line] ?? text.length + 1) - 1;
    const offset = Math.min((starts[row.line - 1] ?? text.length) + (row.column ?? 1) - 1, lineEnd);
    const place = ts.getLineAndCharacterOfPosition(to, Math.min(positions.toInputOffset(offset), original.length));
    return { ...row, line: place.line + 1, column: place.character + 1 };
  };
}

/** `original` with `edits`, which are in source order. */
export function editText(original: string, edits: readonly TextEdit[]): EditedText {
  let text = "";
  let kept = 0;
  for (const [start, end, replacement] of edits) {
    text += original.slice(kept, start) + replacement;
    kept = end;
  }
  text += original.slice(kept);
  const spans = edits.map(
    ([origStart, origEnd, { length }]): SourceEdit => ({ origStart, origEnd, newLength: length }),
  );
  return { text, locate: locator(original, text, new PositionMap(spans)) };
}

/** `original` with the values of `define` in place. */
export function defineText(original: string, define: Record<string, string>): EditedText {
  const { source, positionMap } = applyDefineSubstitutionsWithMap(original, define);
  return { text: source, locate: locator(original, source, positionMap) };
}
