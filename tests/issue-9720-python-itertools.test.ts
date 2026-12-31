// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9720) `itertools`. `itertools-functions.py`, which `issue-9491-python-frontend.test.ts` runs, compares it with CPython. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { IntegerLibrary, ObjectLibrary } from "../src/frontend/python/objects/library.js";
import { pythonProgram } from "../src/frontend/python/program.js";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "import itertools\nitertools.batched([1], 1)": /itertools\.batched is not supported/,
    "import itertools\nitertools._flat([[1]])": /itertools\._flat is not supported/,
    "import itertools\nitertools.permutations([1])": /line 2.*'r' of permutations\(\) has to be a constant number/,
    "from itertools import combinations\ndef f(n: int) -> None:\n    combinations([1], n)":
      /line 3.*'r' of combinations\(\) has to be a constant number/,
    "from itertools import combinations\ncombinations([1], 0)": /an empty tuple is not supported/,
    'from itertools import chain\nchain([1], ["a"])':
      /chain\(tuple\[list\[int\], list\[str\]\]\).* cannot hold a value of type str/,
    "from itertools import chain\nchain.from_list([1])": /'chain' is not defined/,
    "x = 3\nprint(max(*x))": /'\*' in a call is only supported in front of a variable with a tuple/,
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
  };
  for (const [call, message] of Object.entries(reports)) {
    const program = compilePython(`from itertools import islice\n${call}`, { backend });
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
