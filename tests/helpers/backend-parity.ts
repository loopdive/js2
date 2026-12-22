// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8427) What a host can observe of a compiled program, in a form that is equal on both backends.

const INPUTS = [0, 1, 2.5];

/** A number or nothing; any other value has another form on each backend. */
function shown(value: unknown): string {
  // The host gets a small integer of a dynamic value as a number from WasmGC and as a `JSValue` from linear memory.
  if (typeof value === "bigint" && value >> 32n === 0n) return String(Number(BigInt.asIntN(32, value)));
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : String(value);
  return value === undefined ? "nothing" : "object";
}

function outcome(run: () => unknown): string {
  try {
    return shown(run());
  } catch (error) {
    if (error instanceof WebAssembly.Exception) return "exception";
    if (error instanceof WebAssembly.RuntimeError || error instanceof RangeError) return "trap";
    throw error;
  }
}

/** The start of the program, the calls of its exported functions with a few inputs, and its exported globals. */
export function observe(binary: Uint8Array): string[] {
  let exports: WebAssembly.Exports = {};
  const start = outcome(() => {
    exports = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports;
  });
  const rows = [`start: ${start}`];
  for (const [name, value] of Object.entries(exports)) {
    if (value instanceof WebAssembly.Global) rows.push(`${name}: ${outcome(() => value.value)}`);
    if (typeof value !== "function") continue;
    for (const input of value.length ? INPUTS : [0])
      rows.push(`${name}(${input}): ${outcome(() => value(...Array(value.length).fill(input)))}`);
  }
  return rows;
}
