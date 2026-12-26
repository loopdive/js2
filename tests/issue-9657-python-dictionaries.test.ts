// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9657) Dictionaries in Python. `dictionaries.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../src/frontend/python/program.js";

const D = "d: dict[str, int] = {}\n";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "d = {}": /an empty dictionary needs a type/,
    "d = {'a': 1, 2: 1}": /the keys of a dict\[str, int\] are not of type int/,
    "d = {[1]: 1}": /list\[int\] as the type of a key is not supported/,
    [`${D}d[1] = 2`]: /the keys of a dict\[str, int\] are not of type int/,
    [`${D}print(d[1])`]: /the keys of a dict\[str, int\] are not of type int/,
    [`${D}print(1 in d)`]: /'in' between int and dict\[str, int\]/,
    [`${D}print({**d})`]: /'\*\*' in a dictionary/,
    [`${D}print(d.items())`]: /the text of a dict_items/,
    [`${D}d.fromkeys("a")`]: /the method 'fromkeys'/,
    [`${D}d.update(a=1)`]: /by name|keyword/,
    [`${D}print(d < d)`]: /'<' between dict/,
    [`${D}d["a"] = "b"`]: /the value has to be of type int, not str/,
    [`${D}print(d.get("a", 2, 3))`]: /get\(\) takes at most 2 arguments, not 3/,
    "x = [1]\ndel x[0]": /'del' is only supported for a key of a dictionary/,
    "print({1, 2})": /sets are/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it.each(["wasmgc", "linear"] as const)("reports what ends a program with a dictionary on %s", async (backend) => {
  const reports: Record<string, string> = {
    [`${D}print(d["it's"])`]: `KeyError: "it's"`,
    "d = {(1, 'a'): 2}\ndel d[(1, 'b')]": "KeyError: (1, 'b')",
    [`${D}d.popitem()`]: "KeyError: 'popitem(): dictionary is empty'",
    "raise KeyError('a')": "KeyError: 'a'",
    "d = {1: 1}\nfor k in d:\n    d[k + 1] = 1": "RuntimeError: dictionary changed size during iteration",
  };
  for (const [source, error] of Object.entries(reports))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ error });
});
