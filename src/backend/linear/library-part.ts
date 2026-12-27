// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10160) What a program has from the compiled library it is on. The lowered code of the library names type numbers and
// table slots. For that code to be the same in every program, these numbers are given out as if the library were alone,
// and what a program adds between them goes to a room that is left for it.

import type { KeptLibrary } from "./kept-library.js";

/** How many entries of each kind are the library's. They come first in the program. */
export interface LibraryPart {
  readonly types: number;
  readonly functions: number;
  readonly globals: number;
  /** Where its finished functions wait for the next program. */
  readonly kept?: KeptLibrary;
}

export const NO_LIBRARY: LibraryPart = { types: 0, functions: 0, globals: 0 };

/** The entries of the smallest room, by kind. Few programs add more types below one of the library's than that. */
export const ROOM = { types: 16, functions: 64 };

/** The size of a room for `added` entries. One that grows moves what lies behind it, but the same way in many programs. */
export const roomFor = (added: number, smallest: number): number => Math.ceil(Math.max(added, 1) / smallest) * smallest;
