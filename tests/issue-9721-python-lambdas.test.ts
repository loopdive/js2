// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9721) `lambda`. `lambdas.py`, which `issue-9491-python-frontend.test.ts` runs, compares it with CPython. */
import { expect, it } from "vitest";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "def f(n: int) -> None:\n    n += 1\n    g = lambda: n": /line 3.*uses the variable 'n', which changes/,
    "def f() -> None:\n    for i in range(3):\n        g = map(lambda x: x + i, [1])":
      /line 3.*uses the variable 'i', which changes/,
    'def f() -> None:\n    try:\n        raise ValueError("a")\n    except ValueError as e:\n        g = lambda: str(e)':
      /line 5.*uses the variable 'e', which changes/,
    "def f() -> None:\n    i = 0\n    g = (lambda: lambda: i)()\n    i = 5": /line 3, column 18: .*'i', which changes/,
    "f = lambda f, x: f(f, (x, 1))\nf(f, 1)": /a function that calls itself with ever other types/,
    "def f(b: bool) -> None:\n    if b:\n        k = 1\n    g = lambda: k": /line 4.*'k' may have no value here/,
    "f = lambda: k\nprint(f())\nk = 1": /line 1.*the name 'k' is not defined/,
    "f = lambda x: x\nf = lambda x: x + 1": /the lambda of line 1, not the lambda of line 2/,
    "f = lambda n: f(n)\nf(1)": /a function that calls itself needs types/,
    "f = lambda *a: a\nf(1)": /a lambda with '\*' or a default/,
    "f = lambda x: x\nprint(f)": /line 2.*the text of a function is its address/,
    "print(sorted([1], key=lambda v: missing))": /line 1, column 33: the name 'missing' is not defined/,
    "print([1][0](2))": /only a function can be called/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});
