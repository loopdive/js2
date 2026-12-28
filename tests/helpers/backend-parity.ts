// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8427) What a host can observe of a compiled program, in a form that is equal on both backends. An object, a string
// and a thrown value are only known to be there: their contents have another form on each backend. A program that
// checks its own results shows them by the exception it does not throw.
import type { Test262CompileOptions } from "../../src/test262/test262-prepared-entry.js";
import { JS_FLOAT64_ADDEND, JS_TAG, jsValue } from "../../src/shared/contracts/quickjs-layout.js";
import type { Backend } from "./neutral-programs.js";
import { provingOutcome, type ProvingProgram } from "./prepared-proving-programs.js";

/** The last is the NaN that would be `true` in linear memory, boxed as it is. V8 keeps its bits only in typed arrays. */
const INPUTS = new Float64Array([0, 1, 2.5, NaN]);
new BigInt64Array(INPUTS.buffer)[3] = jsValue(JS_TAG.BOOL, 1) + JS_FLOAT64_ADDEND;

/** The options that compile a program for one backend. */
export const laneOptions = (backend: Backend): Pick<Test262CompileOptions, "backend" | "target"> => ({
  backend,
  target: backend === "linear" ? "linear" : "standalone",
});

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
      rows.push(
        `${name}(${input}): ${outcome(() => Reflect.apply(value, undefined, new Float64Array(value.length).fill(input)))}`,
      );
  }
  return rows;
}

/** What a host observes of a proving program on one backend, or how its compile ends. */
export async function observeProgram(program: ProvingProgram, backend: Backend): Promise<string[]> {
  const options = { ...program.options, ...laneOptions(backend) };
  const { outcome: compiled, binary } = await provingOutcome({ ...program, options });
  return binary ? observe(binary) : [compiled];
}
