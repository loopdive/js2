// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10697) Tuples of any length. `long-tuples.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";
import { compileMulti } from "../src/index.js";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "t = tuple([1])\nt[0] = 3": /a value of type tuple\[int, \.\.\.\] has no elements to assign/,
    "t = tuple([1])\nt.append(3)": /the method 'append' of tuple\[int, \.\.\.\] is not supported/,
    "t = tuple([1])\nprint(t + [1])": /'\+' between tuple\[int, \.\.\.\] and list\[int\]/,
    "t = tuple([1])\nprint(t + (1, 'a'))": /'\+' between tuple\[int, \.\.\.\] and tuple\[int, str\]/,
    "t = tuple([1])\nprint('%d' % t)": /'%' with a tuple\[int, \.\.\.\]/,
    "t: tuple[int, ...] = [1]": /has to be of type tuple\[int, \.\.\.\], not list\[int\]/,
    "t: tuple[int, ...] = (1, 'a')": /has to be of type tuple\[int, \.\.\.\], not/,
    "t: list[int] = tuple([1])": /has to be of type list\[int\], not tuple\[int, \.\.\.\]/,
    "t: tuple[int, ..., int] = (1, 2)": /nothing can stand behind '\.\.\.' here/,
    "t: tuple[...] = (1,)": /line 1/,
    "t: tuple[int, str, ...] = (1,)": /line 1/,
    "print(tuple())": /an empty tuple is \(\)/,
    "d: dict[tuple[list[int], ...], int] = {}": /line 1.*list\[int\]/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it.each(["wasmgc", "linear"] as const)("raises what CPython raises on %s", async (backend) => {
  const reports: Record<string, string> = {
    "print(t[5])": "IndexError: tuple index out of range",
    "a, b = t": "ValueError: too many values to unpack (expected 2)",
    "t.index(9)": "ValueError: tuple.index(x): x not in tuple",
  };
  for (const [statement, error] of Object.entries(reports))
    expect(await runPython(compilePython(`t = tuple([1, 2, 3])\n${statement}`, { backend })), statement).toMatchObject({
      error,
    });
});

it.each(["standalone", "linear"] as const)("stays in a file that TypeScript imports on %s", async (target) => {
  const python = `
def ends(numbers: tuple[int, ...]) -> tuple[int, ...]:
    return numbers[:1] + numbers[-1:]
def width(n: int, some: tuple[int, ...] = ()) -> int:
    return len(ends(tuple(range(n))) + some)
def size(t):
    return len(t)
def last(n: int) -> int:
    numbers: tuple[int, ...] = (1, 2, 3)
    if size(numbers) > n:
        return 0
    return ends(tuple(range(n)))[-1]
`;
  const compiled = (main: string) => compileMulti({ "main.ts": main, "m.py": python }, "main.ts", { target, ir: true });
  expect((await compiled('import { last } from "./m.py";\nconsole.log(last(3));')).errors).toEqual([]);
  expect((await compiled('import { ends } from "./m.py";\nconsole.log(ends([1]));')).errors.length).toBeGreaterThan(0);
  expect((await compiled('import { width } from "./m.py";\nconsole.log(width(1));')).errors.length).toBeGreaterThan(0);
});
