// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9705) Exceptions of the program's own. `own-exceptions.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

const E = "class E(Exception):\n    pass\n";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "class E(Exception):\n    def __init__(self) -> None:\n        pass":
      /an exception with code of its own is not supported/,
    [`${E}class F(E, ValueError):\n    pass`]: /a class that extends two others is not supported/,
    "class E(StopIteration):\n    pass": /a class that extends StopIteration is not supported/,
    "class ValueError(Exception):\n    pass": /another exception ValueError is not supported/,
    [`raise E("a")\n${E}`]: /'E' may have no value here/,
    [`def f() -> None:\n    raise E\nf()\n${E}`]: /f\(\) may run before 'E' has a value/,
    [`${E}E = 1`]: /'E' is defined twice/,
    [`${E}def f(e: E) -> None:\n    pass`]: /the type 'E' is not supported/,
    [`${E}raise E(1)`]: /the text of an exception has to be of type str, not int/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it.each(["wasmgc", "linear"] as const)("reports one that nothing handles on %s", async (backend) => {
  const reports: Record<string, string> = {
    [`${E}raise E`]: "E",
    [`${E}raise E("a text")`]: "E: a text",
    [`${E}try:\n    raise E("a")\nexcept ValueError:\n    pass`]: "E: a",
    'class E(KeyError):\n    pass\nraise E("a")': "E: 'a'",
  };
  for (const [source, error] of Object.entries(reports))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ error });
});
