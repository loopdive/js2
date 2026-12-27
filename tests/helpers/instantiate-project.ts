// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { CompileResult } from "../../src/index.js";
import { linkLibrary, linkRegExpModule } from "../../src/runtime.js";

type Hook = (instance: WebAssembly.Instance) => void;
type HookedImports = { readonly __setInstance?: Hook; readonly setInstance?: Hook };

/** An instance of a compiled project, with its library and RegExp engine linked and the host's hooks set. */
export async function instantiateProject(
  result: CompileResult,
  imports: WebAssembly.Imports = result.importObject!,
): Promise<{ instance: WebAssembly.Instance }> {
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  if (result.libraryModule) linkLibrary(result.libraryModule, imports, result.imports);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, imports);
  if (result.regExpModule) linkRegExpModule(instance, result.regExpModule as BufferSource);
  const { __setInstance, setInstance = __setInstance } = imports as unknown as HookedImports;
  setInstance?.(instance);
  return { instance };
}
