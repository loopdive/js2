// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9607) `try` in Python: what ends a program, what the host gets, and what is refused. `exceptions.py`, which
 * `issue-9491-python-frontend.test.ts` runs, compares the rest with CPython.
 */
import { describe, expect, it } from "vitest";
import { compilePython, outcomeOf, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../src/frontend/python/program.js";
import { compileMulti } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";

describe.each(["wasmgc", "linear"] as const)("Python's exceptions on %s", (backend) => {
  const run = (source: string) => runPython(compilePython(source, { backend }));

  it("reports the exception that nothing handles after the last 'finally'", async () => {
    const text = "def text(n: int) -> str:\n    return 'a' if n else ''\n";
    const reports: Record<string, [output: string, error: string]> = {
      "try:\n    raise ValueError('x')\nexcept (TypeError, KeyError):\n    print('no')\nfinally:\n    print('f')": [
        "f\n",
        "ValueError: x",
      ],
      "try:\n    raise ValueError('x')\nexcept ValueError as e:\n    raise TypeError from e": ["", "TypeError"],
      "try:\n    pass\nexcept ValueError:\n    pass\nelse:\n    raise ValueError('late')": ["", "ValueError: late"],
      [`${text}try:\n    raise ValueError(text(1))\nfinally:\n    print(1)`]: ["1\n", "ValueError: a"],
      [`${text}error = ValueError(text(0))\nraise error from None`]: ["", "ValueError"],
      "error = ValueError('kept')\nraise error": ["", "ValueError: kept"],
    };
    for (const [source, [output, error]] of Object.entries(reports))
      expect(await run(source), source).toMatchObject({ output, error });
  });

  it("does not let a program handle a limit that Python does not have", async () => {
    const start = "x = 9007199254740991\nprint(1)\n";
    for (const source of [
      `${start}try:\n    x += 1\nexcept:\n    print('no')\nfinally:\n    print('no')`,
      `${start}def f(x: int) -> int:\n    try:\n        x += 1\n    finally:\n        return 5\nprint(f(x))`,
    ])
      expect(await run(source)).toMatchObject({
        output: "1\n",
        error: "OverflowError: an int beyond 2**53 - 1 is not supported",
      });
  });

  it("raises a TypeError for an exception that is None, not for such a cause", async () => {
    const source = "def f(n: int) -> None:\n    e = ValueError('a') if n else None\n    raise";
    expect(await run(`${source} e\nf(0)`)).toMatchObject({
      error: "TypeError: exceptions must derive from BaseException",
    });
    expect(await run(`${source} e\nf(1)`)).toMatchObject({ error: "ValueError: a" });
    expect(await run(`${source} RuntimeError('k') from e\nf(0)`)).toMatchObject({ error: "RuntimeError: k" });
  });

  it("reports an exception to the host that calls a function", async () => {
    const { exports } = await run(`
def inverse(n: int) -> float:
    if n == 7:
        raise ValueError("seven")
    try:
        return 1 / n
    except ZeroDivisionError:
        return -1.0
def show(n: int) -> None:
    print(inverse(n))
`);
    expect(exports.inverse!(4)).toBe(0.25);
    expect(outcomeOf(exports, () => exports.show!(0))).toEqual({ output: "-1.0\n", error: undefined });
    expect(outcomeOf(exports, () => exports.show!(7))).toEqual({ output: "", error: "ValueError: seven" });
  });
});

it("refuses what it would not run as Python does", () => {
  const raised = "try:\n    a = 1\n    raise ValueError('a')\nexcept ValueError as e:\n    ";
  const refused: Record<string, RegExp> = {
    [`${raised}pass\nprint(e)`]: /line 6, .*'e' may have no value here/,
    [`${raised}print(a)`]: /'a' may have no value here/,
    [`${raised}print(e.args)`]: /the attribute 'args' of Exception/,
    [`${raised}print(e._message)`]: /the attribute '_message' of Exception/,
    [`${raised}print(e._report())`]: /a direct call of _report/,
    [`e = 1\n${raised}pass`]: /'e' has a value before this 'except'/,
    "for i in range(2):\n    try:\n        raise ValueError\n    except ValueError as e:\n        break\nprint(e)":
      /line 6, .*'e' may have no value here/,
    "try:\n    e = ValueError('x')\nfinally:\n    try:\n        raise TypeError('y')\n    except TypeError as e:\n        pass\nprint(e)":
      /line 8, .*'e' may have no value here/,
    "raise ValueError(x=1)": /arguments by name are only supported/,
    "def f() -> None:\n    raise\nf()": /'raise' without an exception/,
    "try:\n    pass\nfinally:\n    raise": /'raise' without an exception/,
    "ValueError = 1\ntry:\n    pass\nexcept ValueError:\n    pass": /only a built-in exception can be handled/,
    "try:\n    pass\nexcept:\n    pass\nexcept ValueError:\n    pass": /default 'except:' must be last/,
    "try:\n    pass": /expected 'except' or 'finally' block/,
    "raise 5": /only a built-in exception can be raised/,
    "raise ValueError(5)": /the text of an exception has to be of type str, not int/,
  };
  for (const [source, reason] of Object.entries(refused)) expect(() => pythonProgram(source, "m.py")).toThrow(reason);
});

describe.each(["standalone", "linear"] as const)("in a file that TypeScript imports on %s", (target) => {
  const compile = (python: string) => {
    const main = `import { f } from "./m.py";
try { f(1); } catch (error) { console.log(String(error)); }`;
    return compileMulti({ "main.ts": main, "m.py": python }, "main.ts", { target, ir: true });
  };

  it("raises an exception that Python has kept, which is no value of TypeScript", async () => {
    const source =
      "error = ValueError('kept')\nclass C:\n    def __init__(self) -> None:\n        self.all = [error]\ndef f(n: int) -> None:\n    if n:\n        raise error\n";
    const { errors, binary } = await compile(source);
    expect(errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    expect(printedText(instance.exports)).toBe("ValueError: kept\n");
  });

  it("refuses 'try'", async () => {
    const { errors } = await compile("def f(n: int) -> None:\n    try:\n        pass\n    finally:\n        pass\n");
    expect(errors).toMatchObject([{ line: 2, message: expect.stringContaining("'try' in a file") }]);
  });
});
