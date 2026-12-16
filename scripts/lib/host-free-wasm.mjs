// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8054) Instantiate a host-free (Prepared standalone) benchmark module and return one export. The sidebar
 * generators smoke-test with it in process and their measurement child loads with it, so both see a module whose
 * top-level code has run. Kept apart from the compiler bundle: the no-JIT child must not load the compiler.
 *
 * @param {BufferSource} binary
 * @param {string} exportName
 * @returns {Promise<Function>}
 */
export async function instantiateKernel(binary, exportName) {
  const { instance } = await WebAssembly.instantiate(binary, {});
  instance.exports.__module_init?.();
  const fn = instance.exports[exportName];
  if (typeof fn !== "function") throw new Error(`Missing wasm export ${exportName}`);
  return fn;
}
