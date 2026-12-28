// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10156) What a program in CPython's interpreter loads when it starts lies in it as bytecode. */
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { interpretedPython } from "../src/compiler/python-interpreter/program.js";
import { runPython } from "../src/runtime/python-run.js";

const read = (path: string) => new Uint8Array(readFileSync(new URL(`../${path}`, import.meta.url)));
const interpreter = {
  module: read("third_party/cpython/interpreter.wasm"),
  library: JSON.parse(brotliDecompressSync(read("third_party/cpython/interpreter-library.json.br")).toString()),
};
const text = (value: string) => () => new TextEncoder().encode(value);

const installed = new Map([
  ["plain.py", text("import colorsys\n")],
  ["stamp/__init__.py", text("import uuid, wave\nfrom .part import *\nSESSION = uuid.uuid4()\n")],
  ["stamp/part.py", text("def where(): return __file__\n")],
  ["unused.py", text("")],
]);

const PROGRAM = `
import plain
import stamp
import os, sys
compiled = []
sys.addaudithook(lambda event, args: compiled.append(args[1]) if event == "compile" else None)
import late
print(stamp.where(), stamp.SESSION.version, late.LOADED)
print(sorted(os.path.join(folder, file) for root in ("/packages", "/python")
             for folder, _, files in os.walk(root) for file in files if file.endswith(".pyc")))
print(sys.dont_write_bytecode, "plain" in sys.modules, sys.pycache_prefix, late.__file__ in compiled)
`;

describe("#10156 bytecode of packages", { timeout: 60_000 }, () => {
  it("keeps it for the modules that the program itself has to load", async () => {
    const all = new Map([...installed, ["late.py", text("LOADED = True\n")] as const]);
    const compile = () =>
      interpretedPython({ main: { name: "main.py", text: PROGRAM }, beside: new Map(), installed: all }, interpreter);
    const { binary } = await compile();
    const { output, error } = await runPython(binary);
    expect(error).toBeUndefined();
    const [first, files, last] = output.split("\n");
    expect(first).toBe("/packages/stamp/part.py 4 True");
    const names = [...files!.matchAll(/'\/([^']*)\/__pycache__\/([^'/]*)\.cpython-314\.pyc'/g)].map(
      ([, directory, name]) => `${directory}/${name}`,
    );
    expect(names).toEqual(expect.arrayContaining(["packages/late", "packages/stamp/__init__", "packages/stamp/part"]));
    expect(names).toContain("python/lib/python3.14/wave");
    // Loaded by the compiler, or by nothing.
    expect(names.filter((name) => /plain|colorsys|unused/.test(name!))).toEqual([]);
    expect(last).toBe("True True None False");
    expect(Buffer.compare((await compile()).binary, binary)).toBe(0);
  });
});
