// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9862) How a program gets js2's own libraries: `CompileOptions.libraryLink`. `"whole-program"` compiles them with the
 * program, `"static"` puts a finished copy of them into its module, and `"dynamic"` leaves them in a module of their own.
 */
export const LIBRARY_LINKS = ["whole-program", "static", "dynamic"] as const;
export type LibraryLink = (typeof LIBRARY_LINKS)[number];

export const isLibraryLink = (value: string | undefined): value is LibraryLink =>
  LIBRARY_LINKS.some((link) => link === value);

/** A library that programs import by `name`, which holds the digest of what they were compiled against. */
export interface LibraryModule {
  readonly name: string;
  readonly binary: Uint8Array;
}

/** (#10767) A module whose first functions, those of a library, programs that leave them out have too, by index. */
export interface NativeLibraryModule {
  readonly module: Uint8Array;
  /** How many functions the library has, behind the imports. */
  readonly functions: number;
}
