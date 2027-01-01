// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9720) `itertools`. `itertools-functions.py`, which `issue-9491-python-frontend.test.ts` runs, compares it with CPython. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { IntegerLibrary, ObjectLibrary } from "../packages/frontend-python/src/objects/library.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "import itertools\nitertools._flat([[1]])": /itertools\._flat is not supported/,
    'from itertools import chain\nchain([1], ["a"])':
      /chain\(tuple\[list\[int\], list\[str\]\]\).* cannot hold a value of type str/,
    "from itertools import chain\nchain.from_list([1])": /'chain' is not supported as a value/,
    "x = 3\nprint(max(*x))": /'\*' in front of a value is not supported/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it("takes a module by another name, and the elements of a tuple as arguments", async () => {
  const source = `import itertools as it, math as m
pair = (9.0, 2.0)
print(list(it.chain([1], [2])), m.sqrt(4), m.pow(*pair), max(1.0, *pair))`.replace(", math", "\nimport math");
  const { output } = await runPython(compilePython(source, { backend: "wasmgc" }));
  expect(output).toBe("[1, 2] 2.0 81.0 9.0\n");
});

it.each(["wasmgc", "linear"] as const)("raises what CPython raises on %s", async (backend) => {
  const reports: Record<string, string> = {
    "islice([1], -1)": "Stop argument for islice() must be None or an integer: 0 <= x <= sys.maxsize.",
    "islice([1], -1, 2)": "Indices for islice() must be None or an integer: 0 <= x <= sys.maxsize.",
    "islice([1], 0, 2, 0)": "Step for islice() must be a positive integer or None.",
    "combinations([1], -1)": "r must be non-negative",
    "combinations_with_replacement([1], -1)": "r must be non-negative",
    "permutations([1], -1)": "r must be non-negative",
    "product([1], repeat=-1)": "repeat argument cannot be negative",
    "tee([1], -1)": "n must be >= 0",
    "batched([1], 0)": "n must be at least one",
  };
  for (const [call, message] of Object.entries(reports)) {
    const program = compilePython(`from itertools import ${call.split("(")[0]}\n${call}`, { backend });
    expect(await runPython(program), call).toMatchObject({ error: `ValueError: ${message}` });
  }
});

it("evaluates a range for code of our own library once", async () => {
  const library = (name: string): Buffer => readFileSync(new URL(`../third_party/cpython/${name}`, import.meta.url));
  const objects = new ObjectLibrary(library("objects.wasm"), new IntegerLibrary(library("integers.wasm")));
  const source = 'import json\ndef size():\n    print("once")\n    return 3\njson.dumps(range(size()))';
  const { output } = await runPython(compilePython(source, { backend: "wasmgc", objects }));
  expect(output).toBe("once\n");
});
