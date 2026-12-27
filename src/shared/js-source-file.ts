// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/** `.js` / `.mjs` / `.cjs` / `.jsx`: a file with no TypeScript annotations available. */
export const JS_SOURCE_FILE_RE = /\.[cm]?jsx?$/i;

/** Whether `node` is JavaScript's, so TypeScript would infer its type. */
export const isInJavaScriptFile = (node: ts.Node | undefined): node is ts.Node =>
  node !== undefined && JS_SOURCE_FILE_RE.test(node.getSourceFile().fileName);

/** Whether TypeScript's parser read `file` as JavaScript, or js2 has taken its types out (`type-hints.ts`). */
export const isJavaScriptSyntax = (file: ts.SourceFile): boolean => (file.flags & ts.NodeFlags.JavaScriptFile) !== 0;
