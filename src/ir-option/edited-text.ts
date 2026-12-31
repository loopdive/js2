// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9194) The way back from a place in a text the compiler edited to the user's text. Lines and columns count from 1. */
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { applyDefineSubstitutionsWithMap } from "../compiler/define-substitution.js";
import type { CompileError } from "../index.js";
import type { LocatePlace } from "../ir/control-flow/unsupported-throws.js";
import { lineStarts } from "../ir/program/source-map-position.js";
import { PositionMap, type SourceEdit } from "../position-map.js";
import { isValueBridgeFile } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";

/** A place in a program; without a line it is the file's. */
export type Place = Partial<Pick<CompileError, "file" | "line" | "column">>;

export type TextEdit = readonly [start: number, end: number, text: string];

/** A text, and what it was made of. All data, so that a thread can take it. */
export interface EditedText {
  readonly text: string;
  readonly original: string;
  readonly stages: PositionMap["stages"];
}

/** The file that one of a program was made of, and how where the text is another. */
export interface FileOrigin {
  readonly file: string;
  readonly edited?: EditedText;
}

/** What the files of a program were in the form before. The names that lead to them are normalized. */
export type FileOrigins = ReadonlyMap<string, FileOrigin>;

export type Locate = <Row extends Place>(row: Row) => Row;

function locator({ original, text, stages }: EditedText): Locate {
  const positions = PositionMap.ofStages(stages);
  if (positions.isIdentity) return (row) => row;
  // TypeScript reads only the text and keeps the line starts it computes.
  const to = { text: original } as ts.SourceFileLike;
  const starts = lineStarts(text);
  return (row) => {
    if (!row.line) return row;
    // (#9571) The compiler can have put code of its own in a line, which is then longer than here.
    const lineEnd = (starts[row.line] ?? text.length + 1) - 1;
    const offset = Math.min((starts[row.line - 1] ?? text.length) + (row.column ?? 1) - 1, lineEnd);
    const place = ts.getLineAndCharacterOfPosition(to, Math.min(positions.toInputOffset(offset), original.length));
    return { ...row, line: place.line + 1, column: place.character + 1 };
  };
}

const locators = new WeakMap<EditedText, Locate>();

/** The place in the original text of `edited`. */
export function originalPlace<Row extends Place>(edited: EditedText, row: Row): Row {
  let locate = locators.get(edited);
  if (!locate) locators.set(edited, (locate = locator(edited)));
  return locate(row);
}

/** The place in the user's text, whose file has the name the user gave it. `forms`: from the last form to the first. */
export const userPlace = <Row extends Place>(forms: readonly FileOrigins[], row: Row): Row =>
  forms.reduce((place, origins) => {
    const origin = place.file === undefined ? undefined : origins.get(normalizeMultiFileName(place.file));
    return origin ? { ...(origin.edited ? originalPlace(origin.edited, place) : place), file: origin.file } : place;
  }, row);

/** (#10727) Holds only `forms`: a function written where the program is analyzed keeps its syntax trees. */
export const locateIn =
  (forms: readonly FileOrigins[]): Locate =>
  (row) =>
    userPlace(forms, row);

/** The place that an error thrown by unsupported code names. The code of the bridge to JavaScript has none. */
export const placeToThrow =
  (forms: readonly FileOrigins[]): LocatePlace =>
  (place) =>
    isValueBridgeFile(place.file) ? {} : userPlace(forms, place);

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
  return { text, original, stages: [spans] };
}

/** `original`, the text of `file`, with the values of `define` in place. */
export function defineText(file: string, original: string, define: Record<string, string>): EditedText {
  const { source, positionMap } = applyDefineSubstitutionsWithMap(original, define, undefined, file);
  return { text: source, original, stages: positionMap.stages };
}
