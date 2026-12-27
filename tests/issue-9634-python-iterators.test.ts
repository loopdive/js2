// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9634) Generators and iterators in Python. `iterators.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../src/frontend/python/program.js";
import { compileMulti } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";

const TYPING = "from typing import Iterator\n";
const ONE = `${TYPING}def one() -> Iterator[int]:\n    yield 1\n`;

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "def f() -> int:\n    yield 1": /f\(\) has to declare the type of what it gives/,
    "def f() -> Iterator[int]:\n    yield 1": /'Iterator' may have no value here/,
    [`${TYPING}def f(x: Iterator[int]) -> None:\n    pass`]: /'Iterator' is only supported as what a function with/,
    [`${TYPING}def f() -> Iterator[float]:\n    yield 1`]: /the value of 'yield' has to be of type float, not int/,
    [`${TYPING}def f() -> Iterator[int]:\n    x = yield 1`]: /'yield' as a value .* is not supported/,
    [`${TYPING}def f() -> Iterator[int]:\n    try:\n        yield 1\n    finally:\n        pass`]:
      /'yield' in an 'except', an 'else' or with a 'finally'/,
    "print(yield 1)": /'yield' as a value or outside of a function/,
    "from typing import Optional": /typing\.Optional is not supported/,
    [`${ONE}print(one())`]: /the text of an iterator is its address/,
    "print((x for x in [1]))": /a generator expression is only supported in a call/,
    "next([1])": /next takes an iterator/,
    "print(sum(['a']))": /'\+=?' between int and str/,
    "print([1, 2][::2])": /a step in a slice/,
    "zip([1], strict=True)": /has no parameter 'strict'/,
    "for x in 5:\n    pass": /a loop over int is not supported/,
  };
  for (const [source, reason] of Object.entries(refused)) expect(() => pythonProgram(source, "m.py")).toThrow(reason);
});

it("starts a generator without types only when asked for its first value", async () => {
  const source = {
    name: "m.py",
    text: "def f():\n    print(1)\n    return\n    yield\ng = f()\nprint(0)\nprint(list(g))",
  };
  const { output, error } = await runPython(compileEvaluatedPython(source, () => undefined));
  expect(error).toBeUndefined();
  expect(output).toBe("0\n1\n[]\n");
});

it("runs a generator in a program without types", async () => {
  const source = { name: "m.py", text: "def f():\n    yield 1\n    print(2)\nfor x in f():\n    print(x)" };
  expect((await runPython(compileEvaluatedPython(source, () => undefined))).output).toBe("1\n2\n");
});

it.each(["wasmgc", "linear"] as const)("reports what ends a program in a generator on %s", async (backend) => {
  const reports: Record<string, string> = {
    [`${ONE}g = one()\nnext(g)\nnext(g)`]: "StopIteration",
    [`${TYPING}def f() -> Iterator[int]:\n    yield 1\n    raise StopIteration\nfor x in f():\n    pass`]:
      "RuntimeError: generator raised StopIteration",
    "print(max([1][1:]))": "ValueError: max() iterable argument is empty",
  };
  for (const [source, error] of Object.entries(reports))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ error });
});

it.each(["standalone", "linear"] as const)(
  "runs generators in a file that TypeScript imports on %s",
  async (target) => {
    const python = `${TYPING}
def squares(n: int) -> Iterator[int]:
    for i in range(n):
        yield i * i
def odd(n: int) -> list[int]:
    return [square for square in squares(n) if square % 2]
`;
    const main = `import { odd } from "./m.py";\nconsole.log(odd(6).join());`;
    const { errors, binary } = await compileMulti({ "main.ts": main, "m.py": python }, "main.ts", { target, ir: true });
    expect(errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    expect(printedText(instance.exports)).toBe("1,9,25\n");
    const other = { "main.ts": 'import { squares } from "./m.py";\nsquares(1);', "m.py": python };
    expect((await compileMulti(other, "main.ts", { target, ir: true })).errors.length).toBeGreaterThan(0);
  },
);
