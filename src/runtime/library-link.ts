// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9862) Instantiates a program that imports its library. Each program gets an instance of the library of its own: the
// code is shared, the built-in objects are not.

import type { LibraryModule } from "../shared/contracts/library-link.js";

const UNKNOWN = (): number => Number.NaN;

/** What a program declares that it asks of its host. */
type Declared = readonly { readonly module: string; readonly name: string }[];

/**
 * The library asks its host for more than some of its programs need, and reads the clocks when it starts. For what the
 * program does not declare, `imports` gets the answer that a program which carries the library has there. What it declares
 * and `imports` lacks stays an error.
 */
function withUnneeded(library: WebAssembly.Module, imports: WebAssembly.Imports, declared: Declared) {
  const given = { ...imports };
  for (const { module, name } of WebAssembly.Module.imports(library))
    if (!declared.some((needed) => needed.module === module && needed.name === name))
      given[module] = { [name]: UNKNOWN, ...given[module] };
  return given;
}

/** Adds the library to what the program imports. */
export function linkLibrary({ name, binary }: LibraryModule, imports: WebAssembly.Imports, declared: Declared): void {
  const library = new WebAssembly.Module(binary as BufferSource);
  imports[name] = new WebAssembly.Instance(library, withUnneeded(library, imports, declared)).exports;
}

/** An engine without the options ignores them, and takes the functions that `imports` has for the same names. */
const compileModule = WebAssembly.compile as (
  bytes: BufferSource,
  options: { readonly builtins: readonly string[]; readonly importedStringConstants: string },
) => Promise<WebAssembly.Module>;
const BUILTINS = { builtins: ["js-string"], importedStringConstants: "string_constants" };

/** The bytes of the library from where `program` came from, or undefined for a response that no address gave. */
export async function libraryBeside(program: Response, libraryName: string): Promise<ArrayBuffer | undefined> {
  if (!program.url) return undefined;
  const library = await fetch(new URL(`${libraryName}.wasm`, program.url));
  if (!library.ok) throw new Error(`${library.url} answered with status ${library.status}`);
  return library.arrayBuffer();
}

/** The same for a page, where a large module must not compile on the main thread: `libraryName` is what the program imports. */
export async function instantiateBesideLibrary(
  program: BufferSource,
  library: BufferSource | undefined,
  libraryName: string,
  imports: WebAssembly.Imports,
  declared: Declared,
): Promise<WebAssembly.Instance> {
  if (!library) throw new Error(`This program needs the bytes of ${libraryName}.wasm as options.libraryModule`);
  const [shared, own] = await Promise.all([library, program].map((bytes) => compileModule(bytes, BUILTINS)));
  const { exports } = await WebAssembly.instantiate(shared!, withUnneeded(shared!, imports, declared));
  return WebAssembly.instantiate(own!, { ...imports, [libraryName]: exports });
}
