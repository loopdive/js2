// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10767) Programs without the functions of the compiled library they are on. clang builds the functions of the library's
// module once, as weak ones: a program is linked with that object, and those that it has in another form replace them.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OP } from "../emit/opcodes.js";
import type { NativeLibraryModule } from "../shared/contracts/library-link.js";
import { type ClangTool, run } from "./clang.js";
import { decodeModule } from "./decode-module.js";
import { llvmObjectStore, type NativeObjectStore } from "./llvm-objects.js";
import type { LlvmFunction } from "./llvm-definitions.js";
import type { TranslatedModule } from "./module-to-llvm.js";
import { digest, type FunctionTexts, ownText, weakText } from "./shared-functions.js";

/** The functions of a library as clang builds them. */
export interface LinkedLibrary {
  readonly object: Uint8Array;
  /** The LLVM module of `binary`, which lacks functions of the library, with those that it has in a form of its own. */
  ownText(binary: Uint8Array, program: TranslatedModule): string;
}

/** `objects` keeps the object for later programs. */
export function linkedLibrary(
  library: NativeLibraryModule,
  translate: (binary: Uint8Array) => TranslatedModule,
  tool: ClangTool,
  objects?: NativeObjectStore,
): LinkedLibrary {
  const { texts, object } = libraryObject(library, translate, tool, objects);
  return {
    object,
    ownText(binary, program) {
      const without = leftOut(binary, library);
      return ownText(program, (fn: LlvmFunction, index) => !without.has(index) && texts[fn.head] !== digest(fn));
    },
  };
}

/** The object, and what tells the texts of its functions. */
function libraryObject(
  { module }: NativeLibraryModule,
  translate: (binary: Uint8Array) => TranslatedModule,
  tool: ClangTool,
  objects: NativeObjectStore | undefined,
): { readonly texts: FunctionTexts; readonly object: Uint8Array } {
  const cache = objects && llvmObjectStore(objects, tool);
  const library = createHash("sha256").update(module).digest("hex");
  const [list, built] = [cache?.read(library, "library.json"), cache?.read(library, "library.o")];
  if (list && built) return { texts: JSON.parse(Buffer.from(list).toString()) as FunctionTexts, object: built };
  const program = translate(module);
  const texts = Object.fromEntries(program.functions.map((fn) => [fn.head, digest(fn)]));
  const object = compiled(weakText(program), tool);
  cache?.write(library, "library.json", Buffer.from(JSON.stringify(texts)));
  cache?.write(library, "library.o", object);
  return { texts, object };
}

function compiled(text: string, { compiler, flags }: ClangTool): Uint8Array {
  const folder = mkdtempSync(join(tmpdir(), "js2-library-"));
  try {
    const [source, object] = [join(folder, "library.ll"), join(folder, "library.o")];
    writeFileSync(source, text);
    run(compiler, [...flags, source, "-o", object]);
    return readFileSync(object);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The functions of `binary` that the compiler left out: they have no code, and an index of the library. */
function leftOut(binary: Uint8Array, { functions: count }: NativeLibraryModule): ReadonlySet<number> {
  const { imports, functions } = decodeModule(binary);
  const hasNone = (start: number) => binary[start] === OP.unreachable && binary[start + 1] === OP.end;
  return new Set(functions.slice(0, count).flatMap(({ start }, at) => (hasNone(start) ? [imports.length + at] : [])));
}
