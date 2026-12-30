// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9864) The places that a report shows to the author.
import type { SourcePlace } from "../ir/text/source-place.js";
import { ts } from "../ts-api.js";

const LONGEST_CODE = 60;

const onOneLine = (code: string): string => code.replace(/\s+/g, " ").trim();
const shortened = (code: string): string => (code.length > LONGEST_CODE ? `${code.slice(0, LONGEST_CODE - 1)}…` : code);
export const codeOf = (node: ts.Node): string => shortened(onOneLine(node.getText()));

/** `place`, located in `text`, which the author wrote: with its line there where the compiler has rewritten the code. */
export function asWritten(place: SourcePlace, text: string): SourcePlace {
  if (onOneLine(text).includes(place.code.replace(/\u2026$/, ""))) return place;
  return {
    ...place,
    code: shortened(onOneLine(text.split(/\r?\n/)[place.line - 1] ?? "")),
  };
}

/** `node` as a reader is shown it: a name with what is done with it, a parameter with its function. */
export function placeOf(node: ts.Node): SourcePlace {
  const source = node.getSourceFile();
  const isPart = ts.isParameter(node) || (ts.isIdentifier(node) && !ts.isSourceFile(node.parent.parent));
  const shown = isPart ? node.parent : node;
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart());
  return {
    file: source.fileName,
    line: line + 1,
    column: character + 1,
    code: codeOf(shown),
  };
}
