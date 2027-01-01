// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9651) `int | str` and `isinstance` in Python. `unions.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

const F = "def f(x: int | str | list[int], y: int | str) -> None:\n    ";

it("refuses an operation that not every type of the value has", () => {
  const refused: Record<string, RegExp> = {
    [`${F}print(y + 1)`]: /'\+' between int \| str and int/,
    [`${F}if isinstance(x, (int, str)):\n        print(x + 1)`]: /'\+' between int \| str \| list\[int\] and int/,
    [`${F}if isinstance(y, int):\n        y = "a"\n        print(y + 1)`]: /'\+' between str and int/,
    [`${F}while isinstance(y, int):\n        print(1)\n    y = 1.5`]: /has to be of type int \| str, not float/,
    [`${F}for i in range(2):\n        print(y + 1 if isinstance(y, int) else y + 1)`]: /'\+' between str and int/,
    [`${F}print(isinstance(y, bytes))`]: /isinstance with 'bytes' is not supported/,
    [`${F}print(isinstance(y, 3))`]: /only supported with the names of types/,
    [`${F}print(isinstance(y))`]: /isinstance takes a value and a type/,
    [`${F}print(x < y)`]: /'<' between int \| str \| list\[int\] and int \| str/,
    "class A:\n    def __init__(self, a: int | 'A') -> None:\n        pass": /write the quotes around the whole type/,
    "x: None | None = None": /None is no type of a value/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it.each(["wasmgc", "linear"] as const)(
  "ends where an instance that is None goes into a union on %s",
  async (backend) => {
    const source = `class A:
    def __init__(self) -> None:
        self.n = 1
def find(k: int) -> A | None:
    return A() if k else None
def f(x: A | int) -> bool:
    return isinstance(x, A)
print(f(find(1)))
try:
    f(find(0))
except TypeError:
    print("handled")`;
    expect(await runPython(compilePython(source, { backend }))).toMatchObject({
      output: "True\n",
      error: "TypeError: None where the type of the value has no None is not supported",
    });
  },
);
