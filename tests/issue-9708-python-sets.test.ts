// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9708) Sets. `sets.py`, which `issue-9491-python-frontend.test.ts` runs, compares them and their order with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "s = set()": /an empty set needs a type: name: set\[int\] = set\(\)/,
    "s = {[1]}": /list\[int\] as the type of an element of a set is not supported/,
    "s = {{1}}": /set\[int\] as the type of an element of a set is not supported/,
    's = {1}\ns.add("a")': /a set\[int\] cannot hold a value of type str/,
    's = {1} | {"a"}': /a set\[int\] cannot hold a value of type str/,
    "s = {1} | [2]": /'\|' between set\[int\] and list\[int\] is not supported/,
    "s = {1} + {2}": /'\+' between set\[int\] and set\[int\] is not supported/,
    "s = {1}\ns += {2}": /'\+' between set\[int\] and set\[int\] is not supported/,
    "f = frozenset([1])\nf.add(2)": /the method 'add' of frozenset\[int\] is not supported/,
    "s = {1}\ns._drop(0)": /the method '_drop' of set\[int\] is not supported/,
    "s = {1}\ns.add(1, 2)": /add\(\) takes one argument, not 2/,
    "s = {1}\ns.pop(1)": /pop\(\) takes no arguments, not 1/,
    "s = set([1], [2])": /set\(\) takes at most one argument/,
    "s = {1}\nprint(s[0])": /a value of type set\[int\] has no elements/,
    "print([1] in {1})": /a value of type list\[int\] has no hash here/,
    "from typing import Any\nv: Any = {1}": /has to be of type Any, not set\[int\]/,
    "def set(x: int) -> int:\n    return x\ns: set[int] = {1}": /the program gives 'set' another meaning/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it("leaves the name to a program that gives it another meaning", async () => {
  const source = "def set(x: int) -> int:\n    return x + 1\nprint(set(3))";
  expect(await runPython(compilePython(source, { backend: "wasmgc" }))).toMatchObject({ output: "4\n" });
});

it.each(["wasmgc", "linear"] as const)("reports what ends a program with a set on %s", async (backend) => {
  const reports: Record<string, string> = {
    "s = {1}\ns.remove(2)": "KeyError: 2",
    's = {(1, "a")}\ns.remove((1, "b"))': "KeyError: (1, 'b')",
    "s = {1}\ns.pop()\ns.pop()": "KeyError: 'pop from an empty set'",
    "s = {1}\nfor x in s:\n    s.add(x + 1)": "RuntimeError: Set changed size during iteration",
  };
  for (const [source, error] of Object.entries(reports))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ error });
});
