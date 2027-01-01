// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { stripTypeScriptTypes } from "node:module";

/** Whether a file has what only TypeScript reads, by its name. */
export const hasAnnotations = (fileName: string): boolean => /\.[cm]?ts$/.test(fileName);

/**
 * The text of a file without its annotations, with every position where the file has it. Throws for a text that is no
 * JavaScript without them, such as one with an `enum`.
 */
export const erasedTypes = (fileName: string, text: string): string =>
  hasAnnotations(fileName) ? stripTypeScriptTypes(text) : text;
