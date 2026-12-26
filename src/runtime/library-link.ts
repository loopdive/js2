// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9862) Instantiates a program that imports its library. Each program gets an instance of the library of its own: the
// code is shared, the built-in objects are not.

import type { LibraryModule } from "../shared/contracts/library-link.js";

const UNKNOWN = (): number => Number.NaN;

/**
 * The library asks its host for more than some of its programs need, and reads the clocks when it starts. A program that
 * needs one says so; for the others `imports` gets the answer that a program which carries the library has there.
 */
function withUnneeded(library: WebAssembly.Module, imports: WebAssembly.Imports): WebAssembly.Imports {
  const given = { ...imports };
  for (const { module, name } of WebAssembly.Module.imports(library))
    given[module] = { [name]: UNKNOWN, ...given[module] };
  return given;
}

/** Adds the library to what the program imports. */
export function linkLibrary({ name, binary }: LibraryModule, imports: WebAssembly.Imports): void {
  const library = new WebAssembly.Module(binary as BufferSource);
  imports[name] = new WebAssembly.Instance(library, withUnneeded(library, imports)).exports;
}

/** An engine without the options ignores them, and takes the functions that `imports` has for the same names. */
const compileModule = WebAssembly.compile as (
  bytes: BufferSource,
  options: { readonly builtins: readonly string[]; readonly importedStringConstants: string },
) => Promise<WebAssembly.Module>;
const BUILTINS = { builtins: ["js-string"], importedStringConstants: "string_constants" };

/** The same for a page, where a large module must not compile on the main thread: `libraryName` is what the program imports. */
export async function instantiateBesideLibrary(
  program: BufferSource,
  library: BufferSource | undefined,
  libraryName: string,
  imports: WebAssembly.Imports,
): Promise<WebAssembly.Instance> {
  if (!library) throw new Error(`This program needs the bytes of ${libraryName}.wasm as options.libraryModule`);
  const [shared, own] = await Promise.all([library, program].map((bytes) => compileModule(bytes, BUILTINS)));
  const { exports } = await WebAssembly.instantiate(shared!, withUnneeded(shared!, imports));
  return WebAssembly.instantiate(own!, { ...imports, [libraryName]: exports });
}
