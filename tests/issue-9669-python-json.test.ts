// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9669) `Any` and `json` in Python. `json-values.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

const J = "import json\n";
const X = `${J}x = json.loads('{"a": [1, "b"], "n": 1}')\n`;

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "x: Any = 1": /the type 'Any' is not supported/,
    [`${J}json.dump(1, 2)`]: /json\.dump is not supported/,
    [`${J}json._write(1)`]: /json\._write is not supported/,
    "from json import _write": /json\._write is not supported/,
    [`${J}json.dumps(range(3))`]: /the function 'range' is not defined or not supported/,
    [`${J}json.dumps(1, default=str)`]: /has no parameter 'default'/,
    [`${J}raise json.JSONDecodeError("a", "b", 0)`]: /json\.JSONDecodeError is not supported/,
    [`${X}x.pop("a")`]: /'pop' of an Any needs a question for the type/,
    [`${X}x["a"] = (1, 2)`]: /the value has to be of type Any, not tuple\[int, int\]/,
    [`${X}print(x ** 2)`]: /'\*\*' between Any and int/,
    [`${J}x = [1]\nx.append("a")`]: /append to a list\[int\] takes one int/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it.each(["wasmgc", "linear"] as const)("reports what ends a program with JSON on %s", async (backend) => {
  const reports: Record<string, string> = {
    [`${J}json.loads("[1,")`]: "json.decoder.JSONDecodeError: Expecting value: line 1 column 4 (char 3)",
    [`${X}print(x["b"])`]: "KeyError: 'b'",
    [`${X}print(x["n"]["c"])`]: "TypeError: 'int' object is not subscriptable",
    // Python goes on here, so no `except` takes these.
    [`${X}s: str = x["n"]`]: "TypeError: a value of another type than the declared str is not supported",
    [`${X}def f(n: int) -> int:\n    return n\ntry:\n    f(x["a"])\nexcept TypeError:\n    pass`]:
      "TypeError: a value of another type than the declared int is not supported",
    [`${X}x["a"].append(x)\njson.dumps(x)`]:
      "TypeError: a value for json that is more than 1000 levels deep or contains itself is not supported",
    [`${J}json.loads("9007199254740993")`]: "OverflowError: an int beyond 2**53 - 1 is not supported",
  };
  for (const [source, error] of Object.entries(reports))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ error });
});
