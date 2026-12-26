// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";

/** `.js` / `.mjs` / `.cjs` / `.jsx`: a file with no TypeScript annotations available. */
export const JS_SOURCE_FILE_RE = /\.[cm]?jsx?$/i;

/** Whether `node` is JavaScript's, so TypeScript would infer its type. */
export const isInJavaScriptFile = (node: ts.Node | undefined): node is ts.Node =>
  node !== undefined && JS_SOURCE_FILE_RE.test(node.getSourceFile().fileName);
