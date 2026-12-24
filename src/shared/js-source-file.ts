// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/** `.js` / `.mjs` / `.cjs` / `.jsx`: a file with no TypeScript annotations available. */
export const JS_SOURCE_FILE_RE = /\.[cm]?jsx?$/i;

/** Whether `node` is of a file parsed as JavaScript: an injected prelude has a JavaScript file parsed as TypeScript. */
export function isParsedAsJs(node: ts.Node): boolean {
  return (node.flags & ts.NodeFlags.JavaScriptFile) !== 0;
}
