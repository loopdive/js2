// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7801) The unflagged RegExp literal whose search result is exactly whether it sees a line terminator. The IR's
 * site analysis recognizes it and the WasmGC backend searches for it, so it lives below both.
 */
export const REGEXP_LINE_TERMINATOR_SOURCE = String.raw`\r\n?|\n|\u2028|\u2029`;
