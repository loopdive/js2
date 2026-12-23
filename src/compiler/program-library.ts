// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) A library that is compiled once and carried by each program on top of it. It is a WebAssembly module of its
// own, and what the compiler has to know about it is in a custom section of that module.

import { appendModule, customSection, withCustomSection } from "../emit/append-module.js";
import { emitBinary } from "../emit/binary.js";
import type { WasmModule } from "../ir/types.js";
import { bytesDigest } from "../shared/contracts/text-digest.js";
import type { PhysicalModulePrefix, PrefixResource } from "../wasm/physical/module-prefix.js";
import { releaseOwnedFunctions } from "../wasm/physical/owned-function-data.js";
import type { IrLibraryDriverResult } from "./ir-program-result.js";
import { widenNonDefaultableTypes } from "./output.js";

export interface CompiledLibrary {
  readonly prefix: PhysicalModulePrefix;
  /** The library's own module, without the custom section. */
  readonly module: Uint8Array;
}

const SECTION_NAME = "js2.library";
/** Changes with the meaning of the record. */
const FORMAT = 1;

export function presentLibrary({
  prefix,
  module,
}: Extract<IrLibraryDriverResult, { kind: "library" }>): CompiledLibrary {
  const output = releaseOwnedFunctions(module);
  widenNonDefaultableTypes(output);
  return { prefix, module: emitBinary(output) };
}

/** The module of a program on `library`: the library's entries, and after them the program's. */
export function emitOnLibrary(program: WasmModule, { prefix, module }: CompiledLibrary): Uint8Array {
  const count = (kind: PrefixResource["kind"]) => prefix.resources.filter((resource) => resource.kind === kind).length;
  const rest = emitBinary(program, {
    types: prefix.types.length,
    functions: count("function"),
    tags: count("tag"),
    globals: count("global"),
    declaredFuncRefs: prefix.declaredFuncRefs.length,
  });
  return appendModule(module, rest);
}

/** The custom section. `digest` is of the module, so that a damaged one does not reach a program. */
interface LibraryRecord {
  readonly format: typeof FORMAT;
  readonly digest: string;
  readonly prefix: PhysicalModulePrefix;
}

export function encodeLibrary({ prefix, module }: CompiledLibrary): Uint8Array {
  const record: LibraryRecord = { format: FORMAT, digest: bytesDigest(module), prefix };
  return withCustomSection(module, SECTION_NAME, new TextEncoder().encode(JSON.stringify(record)));
}

export function decodeLibrary(stored: Uint8Array): CompiledLibrary {
  const section = customSection(stored, SECTION_NAME);
  if (!section) throw new Error("this module is not a compiled library");
  const { format, digest, prefix } = JSON.parse(new TextDecoder().decode(section.content)) as LibraryRecord;
  if (format !== FORMAT) throw new Error(`the compiled library has format ${format}, not ${FORMAT}`);
  if (digest !== bytesDigest(section.rest)) throw new Error("the compiled library is damaged");
  return { prefix, module: section.rest };
}
