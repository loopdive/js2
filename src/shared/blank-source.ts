// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** `text` as blanks of the same length and line structure, so a source rewrite moves no position behind it. */
export function blankPreservingLines(text: string): string {
  return text.replace(/[^\r\n]/g, " ");
}
