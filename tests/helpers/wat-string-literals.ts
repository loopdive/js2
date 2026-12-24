// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** The strings a WasmGC module's text form holds as literals: the code units before each `array.new_fixed`. */
export const wasmGcStringLiterals = (wat: string): string[] =>
  [...wat.matchAll(/((?:i32\.const \d+ )+)array\.new_fixed \d+ (\d+)/g)].map(([, units, length]) =>
    String.fromCharCode(
      ...units!
        .match(/\d+(?= )/g)!
        .map(Number)
        .slice(-length!),
    ),
  );
