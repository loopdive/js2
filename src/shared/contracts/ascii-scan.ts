// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `js.object.scan-ascii(text, start, terminator, stopsAtEnd, accepted x 4, stops x 4)` moves a cursor over the code
 * units that are in the set `accepted`. It gives the new cursor, or its complement where the cursor is at the
 * terminator, at one of the stops, or at the end and `stopsAtEnd` is set.
 */
export const ASCII_SCAN_ACCEPTED = 4;
export const ASCII_SCAN_STOPS = ASCII_SCAN_ACCEPTED + 4;
/** No code unit is this terminator. */
export const ASCII_SCAN_NO_TERMINATOR = -1;
