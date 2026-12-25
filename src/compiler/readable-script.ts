// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a JavaScript Script may hold and TypeScript cannot read, made readable for the Prepared path. */
import type { PositionMap } from "../position-map.js";
import { ts } from "../ts-api.js";
import { normalizeForHeadParserCompat } from "./for-head-parser-compat.js";
import { maskFunctionLabels } from "./function-labels.js";
import { normalizeScriptHtmlLikeComments } from "./html-like-comments.js";
import { maskLetStatements } from "./let-statements.js";

/** `source` as the parser reads it, and the map back; the text of each of its functions stays. */
export function readableScript(source: string): { source: string; positionMap: PositionMap } {
  const heads = normalizeForHeadParserCompat(normalizeScriptHtmlLikeComments(source, true), {
    scriptGoal: true,
    keepsFunctionTexts: true,
  });
  return { source: maskFunctionLabels(maskLetStatements(heads.source)), positionMap: heads.positionMap };
}

/** Give the positions in `file`, parsed from the readable text, the lines and columns they have in `source`. */
export function keepSourcePlaces(file: ts.SourceFile, source: string, positionMap: PositionMap): void {
  if (file.text === source) return;
  const supplied = ts.createSourceFile(file.fileName, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  file.getLineAndCharacterOfPosition = (position) =>
    supplied.getLineAndCharacterOfPosition(positionMap.toInputOffset(position));
}
