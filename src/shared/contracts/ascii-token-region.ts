// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** The guarded ASCII token region takes these references followed by its route bitmaps. */
export const ASCII_TOKEN_REGION_FIELDS = [
  "receiver",
  "position",
  "input",
  "forward",
  "forwardSource",
  "reader",
  "readerSource",
  "context",
  "dispatch",
  "dispatchSource",
  "other",
  "otherSource",
  "start",
  "options",
  "locations",
  "override",
  "version",
  "preserve",
  "skip",
  "skipSource",
  "preview",
  "previewSource",
] as const;

export type AsciiTokenRegionField = (typeof ASCII_TOKEN_REGION_FIELDS)[number];

export function asciiTokenRegionOperand(field: AsciiTokenRegionField): number {
  return ASCII_TOKEN_REGION_FIELDS.indexOf(field);
}

export const ASCII_TOKEN_REGION_BITMAP = ASCII_TOKEN_REGION_FIELDS.length;
export const ASCII_TOKEN_REGION_BITMAP_WORDS = 4;
export const ASCII_TOKEN_REGION_PUNCTUATION_BITMAP = ASCII_TOKEN_REGION_BITMAP + ASCII_TOKEN_REGION_BITMAP_WORDS;
export const ASCII_TOKEN_REGION_CONSUME = ASCII_TOKEN_REGION_PUNCTUATION_BITMAP + ASCII_TOKEN_REGION_BITMAP_WORDS;
export const ASCII_TOKEN_REGION_EXIT = ASCII_TOKEN_REGION_CONSUME + ASCII_TOKEN_REGION_BITMAP_WORDS;
export const ASCII_TOKEN_REGION_SKIP = ASCII_TOKEN_REGION_EXIT + ASCII_TOKEN_REGION_BITMAP_WORDS;
export const ASCII_TOKEN_REGION_PREVIEW = ASCII_TOKEN_REGION_SKIP + 1;
export const ASCII_TOKEN_REGION_PREVIEW_BITMAP = ASCII_TOKEN_REGION_PREVIEW + 1;
export const ASCII_TOKEN_REGION_PARAMETERS = ASCII_TOKEN_REGION_PREVIEW_BITMAP + ASCII_TOKEN_REGION_BITMAP_WORDS;
export const ASCII_TOKEN_REGION_WORD_SHIFT = 7;
export const ASCII_TOKEN_REGION_WORD = 1 << ASCII_TOKEN_REGION_WORD_SHIFT;
export const ASCII_TOKEN_REGION_PUNCTUATION = ASCII_TOKEN_REGION_WORD << 1;
