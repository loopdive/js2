// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10767) Programs without the functions of the compiled library they are on. clang builds the functions of the library's
// module once, as weak ones: a program is linked with that object, and those that it has in another form replace them.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { OP } from "../emit/opcodes.js";
import type { NativeLibraryModule } from "../shared/contracts/library-link.js";
import { linkFlags, type NativeResult } from "./build-executable.js";
import { type ClangTool, machineFlags, madeFor, run, selectClang } from "./clang.js";
import { compileRuntime } from "./compile-runtime.js";
import { decodeModule } from "./decode-module.js";
import { llvmObjectStore, type NativeObjectStore } from "./llvm-objects.js";
import type { LlvmFunction } from "./llvm-definitions.js";
import { withMemoryImage } from "./memory-image.js";
import { type TranslatedModule, translateModule } from "./module-to-llvm.js";
import { MAIN_C, RUNTIME_C } from "./runtime-c.js";
import { digest, type FunctionTexts, ownText, weakText, WITHOUT_UNUSED } from "./shared-functions.js";
import { WASI_RUNTIME_C } from "./wasi-c.js";

/** How clang builds the object, and where. */
interface LibraryBuild {
  readonly tool: ClangTool;
  readonly folder: string;
  readonly objects: NativeObjectStore | undefined;
}

/** What tells the texts of the library's functions, and the object in `folder`. */
function libraryObject(
  { module }: NativeLibraryModule,
  translate: (binary: Uint8Array) => TranslatedModule,
  { tool, folder, objects }: LibraryBuild,
): { readonly texts: FunctionTexts; readonly object: string } {
  const cache = objects && llvmObjectStore(objects, tool);
  const library = createHash("sha256").update(module).digest("hex");
  const object = join(folder, "library.o");
  const [list, built] = [cache?.read(library, "library.json"), cache?.read(library, "library.o")];
  if (list && built) {
    writeFileSync(object, built);
    return { texts: JSON.parse(Buffer.from(list).toString()) as FunctionTexts, object };
  }
  const program = translate(module);
  const source = join(folder, "library.ll");
  writeFileSync(source, weakText(program));
  run(tool.compiler, [...tool.flags, source, "-o", object]);
  const texts = Object.fromEntries(program.functions.map((fn) => [fn.head, digest(fn)]));
  cache?.write(library, "library.json", Buffer.from(JSON.stringify(texts)));
  cache?.write(library, "library.o", readFileSync(object));
  return { texts, object };
}

/** The functions of `binary` that the compiler left out: they have no code, and an index of the library. */
function leftOut(binary: Uint8Array, { functions: count }: NativeLibraryModule): ReadonlySet<number> {
  const { imports, functions } = decodeModule(binary);
  const hasNone = (start: number) => binary[start] === OP.unreachable && binary[start + 1] === OP.end;
  return new Set(functions.slice(0, count).flatMap(({ start }, at) => (hasNone(start) ? [imports.length + at] : [])));
}

interface LinkedOptions {
  /** clang's name of the processor. Without it the program is made for the one it is built on. */
  readonly cpu?: string;
  /** Keeps the library's object. */
  readonly objects?: NativeObjectStore;
}

/** Writes the command `binary`, which lacks functions of `library`, as a program for this machine, without optimizing. */
export async function buildOnLibrary(
  binary: Uint8Array,
  library: NativeLibraryModule,
  output: string,
  { cpu = "native", objects }: LinkedOptions,
): Promise<NativeResult> {
  const chosen = selectClang(process.env.CC?.trim());
  const { compiler } = chosen;
  const system = madeFor(compiler);
  const flags = [...machineFlags(cpu), "-O0"];
  const tool = { ...chosen, flags: [...flags, "-ffunction-sections", "-c"] };
  const folder = mkdtempSync(join(dirname(resolve(output)), ".js2-native-"));
  const file = (name: string) => join(folder, name);
  try {
    const runtime = compileRuntime(tool, file("runtime.c"), [RUNTIME_C, WASI_RUNTIME_C, MAIN_C].join("\n"));
    try {
      const translate = (module: Uint8Array) => translateModule(module, { names: ["_start"], isLinked: true }, system);
      const { texts, object } = libraryObject(library, translate, { tool, folder, objects });
      const without = leftOut(binary, library);
      const isOwn = (fn: LlvmFunction, index: number) => !without.has(index) && texts[fn.head] !== digest(fn);
      writeFileSync(file("program.ll"), ownText(translate(withMemoryImage(binary)), isOwn));
      const inputs = [file("program.ll"), object, WITHOUT_UNUSED];
      await runtime;
      run(compiler, [...flags, ...inputs, file("runtime.c.o"), "-o", file("program"), ...linkFlags(system)]);
    } finally {
      await runtime;
    }
    renameSync(file("program"), output);
    return { compiler };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
