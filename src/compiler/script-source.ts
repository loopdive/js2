// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Makes what a Script may hold and TypeScript cannot read parsable, before a compile with an explicit Script goal. */
import { PositionMap } from "../position-map.js";
import { normalizeScriptHtmlLikeComments } from "./html-like-comments.js";
import { insertLetSemicolons } from "./let-statements.js";

/** `source` with its Annex B HTML-like comments masked and (#9101) its `let` statements ended, and the map back to it. */
export function lexScriptSource(
  source: string,
  options: { readonly inferModuleStrictArguments?: boolean },
): { source: string; positionMap: PositionMap } {
  return options.inferModuleStrictArguments === false
    ? insertLetSemicolons(normalizeScriptHtmlLikeComments(source))
    : { source, positionMap: PositionMap.identity() };
}
