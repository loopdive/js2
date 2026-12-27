// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { CompileResult } from "../../src/index.js";
import { linkRegExpModule } from "../../src/runtime.js";

type HookedImports = WebAssembly.Imports & { readonly __setInstance?: (instance: WebAssembly.Instance) => void };

/** An instance of a compiled project, with its RegExp engine linked and the host's hooks set. */
export async function instantiateProject(
  result: CompileResult,
  imports: WebAssembly.Imports = result.importObject!,
): Promise<{ instance: WebAssembly.Instance }> {
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, imports);
  if (result.regExpModule) linkRegExpModule(instance, result.regExpModule as BufferSource);
  (imports as HookedImports).__setInstance?.(instance);
  return { instance };
}
