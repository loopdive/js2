// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9886) A program in Python alone needs no types. The expected texts are CPython's, and PyTorch 2's for nanoGPT. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type CompileOptions, compileMulti } from "../src/index.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

const NANOGPT = new URL("fixtures/python/nanogpt/", import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, NANOGPT), "utf8");
const GENERATE = { "gpt/generate.py": read("generate.py"), "gpt/model.py": read("model.py") };

const compile = (files: Record<string, string>, options: CompileOptions) =>
  compileMulti(files, Object.keys(files)[0]!, { ir: true, deferTopLevelInit: true, ...options });

/** The lines that the program prints, and the error that ends it. */
async function run(files: Record<string, string>, options: CompileOptions): Promise<string[]> {
  const result = await compile(files, options);
  expect(result.errors).toEqual([]);
  expect(result.wat).not.toBe("");
  const lines: string[] = [];
  await instantiateStandalone(result, { onStdout: (line) => lines.push(line) }).catch((error) =>
    lines.push(String(error)),
  );
  return lines;
}

describe.each(["standalone", "linear"] as const)("Python without types on %s", (target) => {
  it("runs, with the Python files beside it", async () => {
    const main = `from parts.tools import name
from tools import twice
counts = {}
for word in "a b a".split():
    counts[word] = counts.get(word, 0) + 1
print(counts, twice("x"), name, __name__)
`;
    const files = {
      "app/main.py": main,
      "app/tools.py": "def twice(x):\n    return x * 2\n",
      "app/parts/tools.py": "name = __name__\n",
    };
    expect(await run(files, { target })).toEqual(["{'a': 2, 'b': 1} xx parts.tools __main__"]);
  });

  it("ends with the exception of the program", async () => {
    expect(await run({ "main.py": "d = {}\nprint(1)\nd['a: b']\n" }, { target })).toEqual(["1", "KeyError: 'a: b'"]);
  });

  it.each([
    [
      "another file",
      { "main.py": "from tools import f\nf([2])", "tools.py": "def f(x):\n    x.__sizeof__()" },
      "tools.py",
      2,
      5,
    ],
    ["an unknown module", { "main.py": "from sockets import S\nS(1)" }, "main.py", 1, 1],
    ["no Python", { "main.py": "def f(a)\n    return a" }, "main.py", 1, 9],
  ] as const)("names the place of an error: %s", async (_, files, file, line, column) => {
    const { success, errors } = await compile(files, { target });
    expect(success).toBe(false);
    expect(errors).toMatchObject([{ file, line, column, severity: "error" }]);
  });

  it("asks for types in a file that TypeScript imports", async () => {
    const files = { "main.ts": `import { f } from "./f.py"; f(1);`, "f.py": "def f(a):\n    return a" };
    const { errors } = await compile(files, { target });
    expect(errors).toMatchObject([{ file: "f.py", line: 1, message: "the parameter 'a' needs a type" }]);
  });
});

describe("a program with the kernels of a library", () => {
  it.each([true, false])("runs nanoGPT, deferred: %s", async (deferTopLevelInit) => {
    const lines = await run(GENERATE, { deferTopLevelInit });
    expect(`${lines.join("\n")}\n`).toBe(read("generate.txt"));
  });

  it("ends with the exception of the program", async () => {
    const main = "import torch\nprint(torch.ones(2).tolist())\nraise ValueError('bad: x')\n";
    expect(await run({ "main.py": main }, {})).toEqual(["[1.0, 1.0]", "ValueError: bad: x"]);
  });

  it("is refused for linear memory", async () => {
    const { success, errors } = await compile(GENERATE, { target: "linear" });
    expect(success).toBe(false);
    expect(errors).toMatchObject([{ file: "gpt/generate.py", message: expect.stringContaining("WasmGC only") }]);
  });
});
