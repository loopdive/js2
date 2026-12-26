// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9862) How a program gets js2's own libraries: `CompileOptions.libraryLink`. `"whole-program"` compiles them with the
 * program, `"static"` puts a finished copy of them into its module, and `"dynamic"` leaves them in a module of their own.
 */
export const LIBRARY_LINKS = ["whole-program", "static", "dynamic"] as const;
export type LibraryLink = (typeof LIBRARY_LINKS)[number];

export const isLibraryLink = (value: string | undefined): value is LibraryLink =>
  LIBRARY_LINKS.some((link) => link === value);

/** A library that programs import by `name`, which names its content: a program never runs on another one. */
export interface LibraryModule {
  readonly name: string;
  readonly binary: Uint8Array;
}
