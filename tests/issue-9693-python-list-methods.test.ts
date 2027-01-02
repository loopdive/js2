// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9693) The methods of lists. `list-methods.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "xs = [1]\nxs *= 2": /'\*=' on a list, which changes it in place, is not supported/,
    "xs = [1]\nxs.append(1, 2)": /append\(\) takes one value/,
    'xs = [1]\nxs.extend(["a"])': /append to a list\[int\] takes one int/,
    "xs = [1]\ndel xs[::2]": /a slice with a step is not supported/,
    "xs = [1]\nxs._drop(0, 1)": /the method '_drop' of list\[int\] is not supported/,
    "xs = [1]\nxs.index(None)": /None needs a type/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it.each(["wasmgc", "linear"] as const)("reports what ends a program with a list on %s", async (backend) => {
  const reports: Record<string, string> = {
    'import json\nx = json.loads("[1]")\nx += 1': "TypeError: 'int' object is not iterable",
    // It would give a new list here, and Python changes the old one.
    'import json\nx = json.loads("[1]")\nx *= 2':
      "TypeError: '*=' on a list, which changes it in place, is not supported",
    'import json\njson.loads("1").extend([2])': "AttributeError: 'int' object has no attribute 'extend'",
  };
  for (const [source, error] of Object.entries(reports))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ error });
});
