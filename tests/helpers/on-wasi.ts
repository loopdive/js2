// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A module made for `target: "wasi"`, instantiated on the system calls of the package's own polyfill.

import { buildWasiPolyfill } from "../../src/runtime.js";

export function instantiateOnWasi(code: BufferSource): Promise<WebAssembly.WebAssemblyInstantiatedSource>;
export function instantiateOnWasi(code: WebAssembly.Module): Promise<WebAssembly.Instance>;
export async function instantiateOnWasi(code: WebAssembly.Module | BufferSource) {
  const system = buildWasiPolyfill();
  const made = await WebAssembly.instantiate(code as BufferSource, { wasi_snapshot_preview1: system });
  const instance = made instanceof WebAssembly.Instance ? made : made.instance;
  if (instance.exports.memory) system.setMemory(instance.exports.memory as WebAssembly.Memory);
  return made;
}
