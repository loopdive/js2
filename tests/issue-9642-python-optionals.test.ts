// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9642) `int | None` in Python. `optionals.py`, which `issue-9491-python-frontend.test.ts` runs, compares it with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

const F = "def f(x: int | None, y: int | None) -> None:\n    ";
const G = "x: int | None = 1\ndef g() -> None:\n    global x\n    x = None\n";

it("refuses a value that can be None where it asks for one that is not", () => {
  const both = /'\+' between int \| None and int/;
  const refused: Record<string, RegExp> = {
    [`${F}print(x + 1)`]: both,
    [`${F}if x is None or y is None:\n        print(1)\n    print(x + 1)`]: both,
    [`${F}if x is None or y is None:\n        print(x + 1)`]: both,
    [`${F}if x is not None:\n        x = y\n        print(x + 1)`]: both,
    [`${F}if x is None:\n        return\n    for i in range(3):\n        print(x + 1)\n        x = y`]: both,
    [`${F}if x is None:\n        return\n    while True:\n        print(x + 1)\n        x = y`]: both,
    [`${F}if x is None:\n        return\n    try:\n        x = y\n        print(1)\n    except ValueError:\n        print(x + 1)`]:
      both,
    [`${F}if x is not None:\n        print([x for x in [y]][0] + 1)`]: both,
    // A function changes it behind the back of the code that has asked.
    [`${G}if x is not None:\n    g()\n    print(x + 1)`]: both,
    [`${F}print(x < y)`]: /'<' between int \| None and int \| None/,
    "x = None": /None needs a type here/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it.each(["wasmgc", "linear"] as const)("knows where a value is not None on %s", async (backend) => {
  const programs: Record<string, string> = {
    [`${F}if x is None or y is None:\n        return\n    print(x + y)\nf(1, 2)\nf(1, None)`]: "3\n",
    [`${F}print(x + 1 if x is not None else None, [None, y])\nf(1, None)\nf(None, 2)`]:
      "2 [None, None]\nNone [None, 2]\n",
    [`${F}while not (x is None or x > 3):\n        print(x + 1)\n        x = x + 1 if y else None\nf(2, 1)\nf(2, 0)`]:
      "3\n4\n3\n",
    [`${G}if x is not None:\n    g()\n    print(x)`]: "None\n",
    // No box is ever made.
    "x: int | None = None\nprint(x is None)": "True\n",
  };
  for (const [source, output] of Object.entries(programs))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ output, error: undefined });
});
