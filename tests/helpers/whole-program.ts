// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Programs that the analysis of the whole program runs for, and the text constants of their modules. */
import { expect } from "vitest";
import { compile } from "../../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./backend-parity.js";
import { wasmGcStringLiterals } from "./wat-string-literals.js";

export type Backend = "wasmgc" | "linear";
export const BACKENDS = ["wasmgc", "linear"] as const;

/** Long enough for the analysis (`whole-program.ts`), with a value of its own that nothing reads. */
const PADDING = `function padding() { return [${"'padding', ".repeat(400)}]; } if (padding().length !== 400) throw 1;`;

export async function compiled(source: string, backend: Backend, goal: object = { scriptGoal: true }) {
  const result = await compile(`${PADDING}\n${source}`, {
    ...laneOptions(backend),
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    fileName: "test.js",
    allowJs: true,
    ...goal,
    emitWat: true,
    skipSemanticDiagnostics: true,
    // Else the top-level code runs while compiling, and the module has nothing left of it (#9059).
    deferTopLevelInit: true,
  });
  expect(result.errors.map((error) => error.message)).toEqual([]);
  return result;
}

/** Whether a text constant of the module contains `mark`. */
export const keepsText = (
  { binary, wat }: Awaited<ReturnType<typeof compiled>>,
  backend: Backend,
  mark: string,
): boolean =>
  backend === "wasmgc"
    ? wasmGcStringLiterals(wat!).some((text) => text.includes(mark))
    : Buffer.from(binary).includes(Buffer.from(mark, "utf16le"));

export const runs = (binary: Uint8Array) => {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  (exports.__module_init as () => void)();
};
