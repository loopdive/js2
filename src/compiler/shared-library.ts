// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9862) A program beside its compiled library: two modules, of which one serves every program.

import { codecsBehindLibrary } from "./joined-codecs.js";
import { appendModule } from "../emit/append-module.js";
import { emitBinary } from "../emit/binary.js";
import { SECTION } from "../emit/opcodes.js";
import type { ModuleLayout } from "../emit/resolve-layout.js";
import { readSections, readU32 } from "../emit/wasm-sections.js";
import { createEmptyModule, type Import, type WasmExport, type WasmModule } from "../ir/types.js";
import type { LibraryModule } from "../shared/contracts/library-link.js";
import { bytesDigest } from "../shared/contracts/text-digest.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import { namedEntries } from "./library-links.js";
import { slotImports } from "../runtime/platform/embedder/host-services.js";
import { type CompiledLibrary, type ProgramOnLibrary, startBehindLibrary } from "./program-library.js";

type Kind = "func" | "tag" | "global";

/** An entry of the library by its index in it, which a program on the library also uses. */
interface Entry {
  readonly index: number;
  readonly desc: Import["desc"] & { readonly kind: Kind };
}

/** The name that the library exports an entry by. */
const nameOf = ({ index, desc: { kind } }: Entry): string => kind[0] + index.toString(36);

/** Everything the library has, because it does not know its programs. */
function libraryEntries({ module: program, library }: ProgramOnLibrary): Entry[] {
  const { functions, tags, globals } = startBehindLibrary(library);
  const typeIndices = [
    ...program.imports.map(({ desc }) => {
      if (desc.kind !== "func") throw new Error("a program on a library imports functions only");
      return desc.typeIdx;
    }),
    ...program.functions.map(({ typeIdx }) => typeIdx),
  ];
  return [
    ...typeIndices.slice(0, functions).map((typeIdx, index) => ({ index, desc: { kind: "func", typeIdx } }) as const),
    ...program.tags.slice(0, tags).map(({ typeIdx }, index) => ({ index, desc: { kind: "tag", typeIdx } }) as const),
    ...program.globals
      .slice(0, globals)
      .map(({ type, mutable }, index) => ({ index, desc: { kind: "global", type, mutable } }) as const),
  ];
}

/** The host functions the library asks, with the types they have in it. */
function hostImports({ module, slots = 0, host }: CompiledLibrary): Import[] {
  const types = readSections(module, "the library").find(({ id }) => id === SECTION.function)!.content;
  let at = readU32(types, 0, "vector").next;
  return slotImports(slots, host === "random").map((host) => {
    const { value: typeIdx, next } = readU32(types, at, "type");
    at = next;
    return { ...host, desc: { kind: "func", typeIdx } };
  });
}

/** The library with its exports: the same for each of its programs, also where one asks the host for less. */
function exportingLibrary({ module: program, library }: ProgramOnLibrary, exports: WasmExport[]): Uint8Array {
  const start = startBehindLibrary(library);
  const imports = hostImports(library);
  const functions = start.functions - imports.length;
  // Some of what the library asks can be functions of the program.
  const first = imports.length - program.imports.length;
  // Only the imports and exports are behind what the library has.
  const itself: WasmModule = {
    ...createEmptyModule(),
    types: [...library.prefix.types],
    imports,
    functions: program.functions.slice(first, first + functions),
    tags: program.tags.slice(0, start.tags),
    globals: program.globals.slice(0, start.globals),
    exports,
  };
  const { module, replacement } = codecsBehindLibrary(itself, library, start.functions);
  return appendModule(library.module, emitBinary(module, { ...start, functions }), {
    imported: imports.length,
    replacement,
  });
}

/** The index of each entry in a module that imports only `imported` of the `count` that the library has. */
function indicesBehind(imported: readonly Entry[], kind: Kind, count: number): (index: number) => number {
  const ofKind = imported.filter(({ desc }) => desc.kind === kind);
  const placed = new Map(ofKind.map(({ index }, position) => [index, position]));
  return (index) => {
    const position = index < count ? placed.get(index) : index - count + ofKind.length;
    if (position === undefined) throw new Error(`the program uses the ${kind} ${index} of its library without a trace`);
    return position;
  };
}

/** The program without its library, and the library for it and all others. */
export function emitBesideLibrary(placed: ProgramOnLibrary): {
  readonly binary: Uint8Array;
  readonly libraryModule: LibraryModule;
} {
  const { module: program, library } = placed;
  const { functions, tags, globals } = startBehindLibrary(library);
  const name = `js2-library-${bytesDigest(library.module)}`;
  const entries = libraryEntries(placed);
  const named = new Set(namedEntries(program, library.links));
  const used = entries.filter(
    ({ index, desc: { kind } }) => kind === "tag" || named.has(kind === "global" ? ~index : index),
  );
  const functionAt = indicesBehind(used, "func", functions);
  const layout: ModuleLayout = {
    func: (handle) => functionAt(physicalFunctionIndex(program, handle)),
    global: indicesBehind(used, "global", globals),
    type: (handle) => handle,
  };
  const own: WasmModule = {
    ...program,
    imports: used.map((entry) => ({ module: name, name: nameOf(entry), desc: entry.desc })),
    functions: program.functions.slice(functions - program.imports.length),
    tags: program.tags.slice(tags),
    globals: program.globals.slice(globals),
    declaredFuncRefs: program.declaredFuncRefs.filter((handle) => {
      const index = physicalFunctionIndex(program, handle);
      return index >= functions || named.has(index);
    }),
  };
  const exports = entries.map((entry) => ({
    name: nameOf(entry),
    desc: { kind: entry.desc.kind, index: entry.index },
  }));
  return {
    binary: emitBinary(own, undefined, layout),
    libraryModule: { name, binary: exportingLibrary(placed, exports) },
  };
}
