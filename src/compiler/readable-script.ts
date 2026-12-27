// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a JavaScript Script may hold and TypeScript cannot read, made readable for the Prepared path. */
import type { PositionMap } from "../position-map.js";
import { maskFunctionLabels } from "../shared/function-labels.js";
import { markMasked } from "../shared/written-over-source.js";
import { ts } from "../ts-api.js";
import { normalizeForHeadParserCompat } from "./for-head-parser-compat.js";
import { normalizeScriptHtmlLikeComments } from "./html-like-comments.js";
import { maskLetStatements } from "./let-statements.js";

interface ReadableScript {
  readonly source: string;
  /** `source` with the labels of its functions, for the texts of the functions around them. */
  readonly labelled: string;
  readonly positionMap: PositionMap;
}

/** `source` as the parser reads it, and the map back; the text of each of its functions stays. */
export function readableScript(source: string): ReadableScript {
  const heads = normalizeForHeadParserCompat(normalizeScriptHtmlLikeComments(source, true), {
    scriptGoal: true,
    keepsFunctionTexts: true,
  });
  const labelled = maskLetStatements(heads.source);
  return { source: maskFunctionLabels(labelled, false), labelled, positionMap: heads.positionMap };
}

/** Give the positions in `file`, parsed from the readable text, the lines and columns they have in `source`. */
export function keepSourcePlaces(file: ts.SourceFile, source: string, script: ReadableScript): void {
  if (file.text === source) return;
  const { labelled, positionMap } = script;
  // Another realm's code may stand behind the script (`withRealmCode`).
  if (script.source !== labelled) markMasked(file, labelled + file.text.slice(labelled.length));
  const supplied = ts.createSourceFile(file.fileName, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  file.getLineAndCharacterOfPosition = (position) =>
    supplied.getLineAndCharacterOfPosition(positionMap.toInputOffset(position));
}
