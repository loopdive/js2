// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10120) Parts of packages in C become a part of a program that runs in CPython's interpreter. */
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { interpretedPython } from "../src/compiler/python-interpreter/program.js";
import { parseObject } from "../src/link/reader.js";
import { runPython } from "../src/runtime/python-run.js";

const read = (path: string) => new Uint8Array(readFileSync(new URL(`../${path}`, import.meta.url)));
const interpreter = {
  module: read("third_party/cpython/interpreter.wasm"),
  library: JSON.parse(brotliDecompressSync(read("third_party/cpython/interpreter-library.json.br")).toString()),
};
/** Built by `scripts/cpython-interpreter/extension.py` from the files beside it. */
const FILE = "tally.cpython-314-wasm32-wasi.so";
const tally = read(`tests/fixtures/python/extension/${FILE}`);
const text = (value: string) => () => new TextEncoder().encode(value);

const compile = (
  program: string,
  installed: Readonly<Record<string, () => Uint8Array>>,
  beside: Readonly<Record<string, () => Uint8Array>> = {},
) =>
  interpretedPython(
    {
      main: { name: "main.py", text: program },
      beside: new Map(Object.entries(beside)),
      installed: new Map(Object.entries(installed)),
    },
    interpreter,
  );

describe("#10120 parts of packages in C", { timeout: 60_000 }, () => {
  it("goes on from what a part did when it was loaded", async () => {
    const packaged = {
      "words/__init__.py": text("from words.tally import *\nadd(1)\n"),
      [`words/${FILE}`]: () => tally,
    };
    const program = `
import words
print(words.name(), words.add(4), words.name(), words.longest(["a", "abcd", "ab"]))
try: words.add("x")
except TypeError as error: print(error)
try: words.longest([1])
except TypeError as error: print(error)
print(words.tally.__name__, words.Mark.__hash__)
`;
    const { binary, foreign } = await compile(program, packaged);
    expect(foreign).toEqual([]);
    expect(await runPython(binary)).toMatchObject({
      output:
        "one 5 many 4\n'str' object cannot be interpreted as an integer\nbad argument type for built-in operation\nwords.tally None\n",
      errorOutput: "",
    });
  });

  it("loads a part beside the program, and one that is first used when the program runs", async () => {
    const program =
      "import time\nprint(time.time() > 0)\nimport tally\nprint(tally.name(), tally.add(1), tally.name())\n";
    const { binary } = await compile(program, {}, { [FILE]: () => tally });
    expect((await runPython(binary)).output).toBe("True\nnone 1 one\n");
  });

  it("ends with a message where a part throws an exception in C++", async () => {
    const program = "import tally\nprint(tally.add(5000))\ntry: tally.add(-2)\nexcept Exception: print('caught')\n";
    const { binary } = await compile(program, {}, { [FILE]: () => tally });
    expect(await runPython(binary)).toMatchObject({
      output: "1000\n",
      error: expect.stringMatching(/^Fatal Python error: .*threw an exception in C\+\+/),
      errorOutput: expect.stringContaining('File "/program/main.py", line 3'),
    });
  });

  it("imports what only a system with files and a network has", async () => {
    const program = `
import mmap, os, ssl
print(ssl.Purpose.SERVER_AUTH.shortname, open(os.devnull, "w").write("text"), repr(open(os.devnull).read()))
for call in (ssl.create_default_context, lambda: mmap.mmap(-1, 10), lambda: open("new", "w")):
    try: call()
    except OSError as error: print(error)
`;
    const { binary } = await compile(program, {});
    expect((await runPython(binary)).output).toBe(
      "serverAuth 4 ''\n[Errno 1] none: a js2 program has no network\n" +
        "a js2 program cannot map files into memory\n[Errno 69] Read-only file system: 'new'\n",
    );
  });

  it("leaves in the program only what its host calls", async () => {
    const { binary } = await compile("import tally\n", { [FILE]: () => tally });
    const names = parseObject("program", binary).exports.map(({ name }) => name);
    expect(names).toContain("__module_init");
    expect(names.filter((name) => /^_?Py/.test(name))).toEqual([]);
  });

  it("names what is built for another Python", async () => {
    const installed = {
      "package/__init__.py": text(""),
      "package/a.cpython-313-wasm32-emscripten.so": () => tally,
      "package/b.abi3.so": text("ELF"),
      "package/tally.abi3.so": () => tally,
    };
    const { binary, foreign } = await compile("from package import tally\nprint(tally.name())\n", installed);
    expect(foreign).toEqual(["package/a.cpython-313-wasm32-emscripten.so", "package/b.abi3.so"]);
    expect((await runPython(binary)).output).toBe("none\n");
  });

  it("names what a part needs and the interpreter lacks", async () => {
    const renamed = Buffer.from(tally);
    renamed.write("PyList_Sizf", renamed.indexOf("PyList_Size"));
    await expect(compile("import tally\n", { [FILE]: () => renamed })).rejects.toThrow(
      "tally needs functions that the interpreter does not have: PyList_Sizf",
    );
  });
});
