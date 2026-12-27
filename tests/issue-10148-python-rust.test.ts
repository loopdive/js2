// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10148) Parts of packages in Rust become a part of a program that runs in CPython's interpreter. */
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
/** Built by `scripts/cpython-interpreter/extension.py` from the files beside it. */
const FILE = "words.cpython-314-wasm32-wasi.so";
const words = read(`tests/fixtures/python/extension-rust/${FILE}`);

const run = async (program: string) => {
  const main = { name: "main.py", text: program };
  const { binary } = await interpretedPython(
    { main, beside: new Map(), installed: new Map([[FILE, () => words]]) },
    interpreter,
  );
  return runPython(binary);
};

describe("#10148 parts of packages in Rust", { timeout: 60_000 }, () => {
  it("calls the system as Rust does", async () => {
    const program = `import words
print(sorted(words.count(["b", "a", "b"]).items()), words.lacks_threads(), words.take(2))
print(words.read("/program/main.py").splitlines()[0])
for path in ("/missing", "/" + "x" * 5000):
    try: words.read(path)
    except OSError as error: print(type(error).__name__)
`;
    expect(await run(program)).toMatchObject({
      output: "[('a', 1), ('b', 2)] True 3\nimport words\nFileNotFoundError\nFileNotFoundError\n",
      errorOutput: "",
    });
  });

  it("ends with Rust's message where a part panics", async () => {
    expect(await run("import words\nprint(words.take(0))\nwords.take(5)\n")).toMatchObject({
      output: "1\n",
      error: expect.stringMatching(
        /panicked at src\/lib\.rs:.*\nindex out of bounds: the len is 3 but the index is 5$/,
      ),
    });
  });
});
