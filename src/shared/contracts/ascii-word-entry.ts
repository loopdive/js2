// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Extra operands following the word scanner's receiver and six cursor keys. */
export const ASCII_WORD_ENTRY_FLAG = 7;
export const ASCII_WORD_ENTRY_OPTIONS = 8;
export const ASCII_WORD_ENTRY_VERSION = 9;
export const ASCII_WORD_ENTRY_BITMAP = 10;
export const ASCII_WORD_ENTRY_METHOD_PROOF = ASCII_WORD_ENTRY_BITMAP + 8;
/** The options proof is valid only on an already authenticated method edge. */
export const ASCII_WORD_ENTRY_METHODS_PROVED = 1;
export const ASCII_WORD_ENTRY_OPTIONS_PROVED = 2;
export const ASCII_WORD_ENTRY_PARAMETERS = ASCII_WORD_ENTRY_METHOD_PROOF + 1;
