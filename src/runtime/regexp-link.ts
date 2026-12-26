// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Install the companion's Wasm entry points before running a deferred start. */
export function linkRegExpModule(program: WebAssembly.Instance, bytes: BufferSource): void {
  if (!bytes) throw new Error("Missing regExpModule bytes for this program");
  new WebAssembly.Instance(new WebAssembly.Module(bytes), { program: program.exports });
  const start = program.exports["js2.regexp.start"];
  if (typeof start === "function") start();
}
