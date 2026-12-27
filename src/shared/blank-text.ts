// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** `text` as spaces, with its line breaks, so that what follows it keeps its place. */
export const blankText = (text: string): string => text.replace(/[^\r\n\u2028\u2029]/g, " ");
