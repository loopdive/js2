// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9678) The methods of `str` and `textwrap`. `texts.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../src/frontend/python/program.js";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    'print("a".encode())': /the method 'encode' of str is not supported/,
    'print("a"._next("a", 0, 1))': /the method '_next' of str is not supported/,
    'print("a".find(part="a"))': /find\(\) takes no argument by the name 'part'/,
    'print("a".strip("a", "b"))': /strip\(\) takes 2 arguments, not 3/,
    'print("a".find(1))': /a value of type int where a method of str takes a value of type str is not supported/,
    'print("a".ljust(1.5))': /a value of type float where a method of str takes a value of type int is not supported/,
    "import textwrap\ntextwrap.TextWrapper()": /textwrap\.TextWrapper is not supported/,
    'import textwrap\ntextwrap.shorten("a", 3, max_lines=2)': /has no parameter 'max_lines'/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it.each(["wasmgc", "linear"] as const)("reports what ends a program with texts on %s", async (backend) => {
  const reports: Record<string, string> = {
    'words: list[str | int] = ["a", 1]\nprint(",".join(words))':
      "TypeError: sequence item 1: expected str instance, int found",
    'print("a".center(5, ""))': "TypeError: The fill character must be exactly one character long",
    'import json\njson.loads("1").upper()': "AttributeError: 'int' object has no attribute 'upper'",
    'import textwrap\ntextwrap.wrap("a", 0)': "ValueError: invalid width 0 (must be > 0)",
    'import textwrap\ntextwrap.wrap("a", 3, max_lines=1)': "ValueError: placeholder too large for max width",
    'print(int("١٢"))': "TypeError: a number in digits other than 0 to 9 is not supported",
    'print("ǆ".title())': "TypeError: the title case of this letter is not supported",
  };
  for (const [source, error] of Object.entries(reports))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ error });
});
