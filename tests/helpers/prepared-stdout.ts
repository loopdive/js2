// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** What a Prepared program that runs as it starts printed (`compilePreparedBenchmark`). */
export function printedBy(binary: Uint8Array): string {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  const length = (exports.__stdout_prepare as () => number)();
  const char = exports.__stdout_char as (at: number) => number;
  return String.fromCharCode(...Array.from({ length }, (_, at) => char(at)));
}
