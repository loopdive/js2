// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Instantiate each verified, import-free CPython kernel only on its first call. */
export function standaloneKernel<T>(data: string): () => T {
  let instance: T | undefined;
  return () => {
    if (!instance) {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      instance = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as unknown as T;
    }
    return instance;
  };
}
