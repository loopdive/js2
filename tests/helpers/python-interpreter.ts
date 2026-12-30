// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { expect } from "vitest";
import { interpretedPython, type PythonInterpreter } from "../../src/compiler/python-interpreter/program.js";
import { runPython } from "../../src/runtime/python-run.js";

const read = (path: string) => new Uint8Array(readFileSync(new URL(`../../${path}`, import.meta.url)));
export const packagedInterpreter: PythonInterpreter = {
  module: read("third_party/cpython/interpreter.wasm"),
  library: JSON.parse(brotliDecompressSync(read("third_party/cpython/interpreter-library.json.br")).toString()),
};

/** The lines that the program prints. */
export async function linesOf(program: string): Promise<string[]> {
  const main = { name: "main.py", text: program };
  const { binary } = await interpretedPython({ main, beside: new Map(), installed: new Map() }, packagedInterpreter);
  const { output, error } = await runPython(binary);
  expect(error).toBeUndefined();
  return output.trimEnd().split("\n");
}
