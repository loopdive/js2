// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9621) Modules of Python's library from CPython's own files. `library.py`, which `issue-9491-python-frontend.test.ts`
 * runs, compares what they do with CPython.
 */
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../src/frontend/python/program.js";
import { compileMulti } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";

it("ships the files of third_party/cpython", () => {
  const { status, stderr } = spawnSync("node", ["scripts/build-python-library.mjs", "--check"], { encoding: "utf8" });
  expect(status, stderr).toBe(0);
});

it("makes one function for each combination of types, and none for a module that is not used", () => {
  const functionsOf = (source: string) =>
    pythonProgram(source, "m.py").input.ir.functions.flatMap(({ name }) => (name.startsWith("heapq.") ? [name] : []));
  const twice = "from heapq import heappush\na = [1]\nb = [1.5]\nheappush(a, 2)\nheappush(a, 3)\nheappush(b, 2.5)";
  expect(functionsOf(twice).sort()).toEqual([
    "heapq._siftdown(list[float],int,int)",
    "heapq._siftdown(list[int],int,int)",
    "heapq.heappush(list[float],float)",
    "heapq.heappush(list[int],int)",
  ]);
  expect(functionsOf("import heapq\nprint(1)")).toEqual([]);
});

it.each(["wasmgc", "linear"] as const)("raises what the Python code raises on %s", async (backend) => {
  const source = "import heapq\nheap: list[int] = []\nheapq.heappop(heap)";
  expect(await runPython(compilePython(source, { backend }))).toMatchObject({
    error: "IndexError: pop from empty list",
  });
});

it("refuses the calls of merge that have no type", () => {
  const refused: Record<string, RegExp> = {
    "merge()": /'iterables' is None or a function here/,
    "merge([1], ['a'])": /append to a list\[int\] takes one int/,
    "merge(*'ab')": /'\*' in a call is only supported in front of a list or a tuple/,
  };
  for (const [call, reason] of Object.entries(refused))
    expect(() => pythonProgram(`from heapq import merge\n${call}`, "m.py"), call).toThrow(reason);
});

/** A class whose code needs `LIMIT`, behind `first`. */
const late = (first: string, init: string, less: string): string => `${first}
class K:
    def __init__(self, v: int) -> None:
        ${init}
    def __lt__(self, o: "K") -> bool:
        return ${less}
`;

it("makes a function for each type, not for each name of a type", async () => {
  const source = `from bisect import bisect
class int:
    def __init__(self, v: float) -> None:
        self.v = v
    def __lt__(self, o: "int") -> bool:
        return self.v < o.v
print(bisect([1, 2, 3], 2), bisect([int(1.5)], int(2.0)))
for i in reversed(range(0, -9007199254740991)):
    print(i)`;
  expect(await runPython(compilePython(source, { backend: "wasmgc" }))).toMatchObject({
    output: "2 1\n",
    error: undefined,
  });
});

it("refuses a call at its own place", () => {
  const list = "import bisect\nimport heapq\nh: list[int] = []\n";
  const refused: Record<string, RegExp> = {
    [`${list}heapq.heappush(h, 1.5)`]:
      /line 4, .*heappush\(list\[int\], float\) of the module heapq: append to a list\[int\] takes one int/,
    [`${list}heapq.heappush(h)`]: /line 4, .*needs a value for 'item'/,
    [`${list}bisect.insort(h, 1, 0, 0, None)`]: /takes 4 arguments, not 5/,
    [`${list}bisect.insort(h, 1, x=2)`]: /gets two values for 'x'/,
    [`${list}bisect.insort(h, 1, y=2)`]: /has no parameter 'y'/,
    [`${list}bisect.bisect(h, None)`]: /'x' is None or a function here/,
    "from heapq import nope": /heapq\.nope is not supported/,
    "from heapq import *": /'import \*' is not supported/,
    "def f() -> None:\n    heappop([1])\nf()\nfrom heapq import heappop": /f\(\) may run before 'heappop' has a value/,
    "from heapq import heappop\ndef heappop(x: int) -> None:\n    pass": /'heappop' is defined twice/,
    "from bisect import bisect\nimport bisect": /line 2, .*'bisect' is defined twice/,
    [`${late("from bisect import insort", "self.v = v * LIMIT", "self.v < o.v")}a = [1]\ninsort(a, 2, key=K)\nLIMIT = 3`]:
      /K\.__init__\(\) may run before 'LIMIT' has a value/,
    [`${late("from heapq import heappush", "self.v = v", "self.v + LIMIT < o.v")}h = [K(1)]\nheappush(h, K(0))\nLIMIT = 3`]:
      /K\.__lt__\(\) may run before 'LIMIT' has a value/,
    "def f(a: int, *, *, b: int) -> int:\n    return a": /named arguments must follow bare \*/,
    "def f(a: int, *,) -> int:\n    return a": /named arguments must follow bare \*/,
    "def f(**k, a) -> None:\n    pass": /arguments cannot follow var-keyword argument/,
    "def f(**k, /) -> None:\n    pass": /arguments cannot follow var-keyword argument/,
    "def f(*a, *b) -> None:\n    pass": /\* argument may appear only once/,
  };
  for (const [source, reason] of Object.entries(refused)) expect(() => pythonProgram(source, "m.py")).toThrow(reason);
});

it.each(["standalone", "linear"] as const)("is there in a file that TypeScript imports on %s", async (target) => {
  const python = `from heapq import heapify, heappop
def smallest(values: list[float], count: int) -> list[float]:
    heapify(values)
    found: list[float] = []
    for _ in range(count):
        found.append(heappop(values))
    return found
`;
  const main = `import { smallest } from "./m.py";
console.log(smallest([5, 1.5, 4], 2).join());
try { smallest([], 1); } catch (error) { console.log(String(error)); }`;
  const { errors, binary } = await compileMulti({ "main.ts": main, "m.py": python }, "main.ts", { target, ir: true });
  expect(errors).toEqual([]);
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  expect(printedText(instance.exports)).toBe("1.5,4\nIndexError: pop from empty list\n");
});
