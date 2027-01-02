// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Share compiled code, never the evaluator callbacks of an extension. */
export function kernelModule(data: string): () => WebAssembly.Module {
  let module: WebAssembly.Module | undefined;
  return () => (module ??= new WebAssembly.Module(Uint8Array.from(atob(data), (c) => c.charCodeAt(0))));
}

/** Instantiate each verified, import-free CPython kernel only on its first call. */
export function standaloneKernel<T>(data: string): () => T {
  const compiled = kernelModule(data);
  let instance: T | undefined;
  return () => (instance ??= new WebAssembly.Instance(compiled()).exports as unknown as T);
}
