// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";

const fixture = (ext: string) => readFileSync(new URL(`fixtures/python/loop-else.${ext}`, import.meta.url), "utf8");
const evaluate = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined);

describe.each(["wasmgc", "linear", "evaluated"] as const)("Python loop else on %s", (backend) => {
  const compile = (text: string) => (backend === "evaluated" ? evaluate(text) : compilePython(text, { backend }));

  it("matches CPython for empty, nested and interrupted loops", async () => {
    const { output, error, exports } = await runPython(compile(fixture("py")));
    expect(error).toBeUndefined();
    expect(output).toBe(fixture("txt"));
    if (backend !== "evaluated") {
      // The target survives a break even when the only other path returns.
      expect(exports.search!(100, 89)).toBe(89);
      expect(exports.search!(100, 100)).toBe(-1);
      expect(exports.walk!(7, 5)).toBe(6);
    }
  });

  it("skips else when a pass raises", async () => {
    const { output, error } = await runPython(
      compile(`for i in range(1):
    print("before")
    raise ValueError("stop")
else:
    print("after")
`),
    );
    expect({ output, error }).toEqual({ output: "before\n", error: "ValueError: stop" });
  });

  it("rejects jumps in else without an enclosing loop", () => {
    expect(() => compile("while False: pass\nelse: break")).toThrow("line 2, column 7: 'break' outside loop");
    expect(() => compile("for i in range(1): pass\nelse: continue")).toThrow(
      "line 2, column 7: 'continue' not properly in loop",
    );
  });
});

it("keeps the final value of a named while condition in else", async () => {
  const { output, error } = await runPython(
    evaluate(`n = 4
while n := n - 1:
    print(n)
else:
    print("done", n)`),
  );
  expect(error).toBeUndefined();
  expect(output).toBe("3\n2\n1\ndone 0\n");
});

it("does not carry loop targets into a class or function definition", () => {
  expect(() => evaluate("while True:\n    class A(metaclass=type):\n        break")).toThrow(
    "line 3, column 9: 'break' outside loop",
  );
  expect(() => evaluate("for i in range(1):\n    def f():\n        continue")).toThrow(
    "line 3, column 9: 'continue' not properly in loop",
  );
});

it("does not assume an assignment in else reached a break", () => {
  const source = `def missing(n: int) -> int:
    for i in range(n):
        if i == 0:
            break
    else:
        value = 42
    return value
print(missing(1))`;
  expect(() => compilePython(source, { backend: "wasmgc" })).toThrow("'value' may have no value here");
  expect(() => evaluate(source)).toThrow("UnboundLocalError");
});

it("runs else once after range, while and list loops left for Wasm", async () => {
  const { output, error } = await runPython(
    evaluate(`import torch
n = torch.tensor([3]).item()
total = 0
for i in range(n):
    total += i
else:
    print("for", total)
while n:
    n -= 1
else:
    print("while", n)
for x in torch.tensor([2, 5]).tolist():
    print(x)
else:
    print("list")
`),
  );
  expect(error).toBeUndefined();
  expect(output).toBe("for 3\nwhile 0\n2\n5\nlist\n");
});

it("knows at run time whether a break skips else", async () => {
  const { output, error } = await runPython(
    evaluate(`import torch
def first(n, wanted):
    for i in range(n):
        if i == wanted: break
        if i == 7: return "seven"
    else:
        return "exhausted"
    return "found"
for n, wanted in [(0, 1), (3, 1), (3, 5), (9, 8)]:
    print(first(torch.tensor([n]).item(), wanted))

n = torch.tensor([3]).item()
count = 0
while count < n:
    count += 1
    for i in range(n):
        if i == count: break
    else:
        print("no", count)
        break
    print("yes", count)
else:
    print("not reached")
`),
  );
  expect(error).toBeUndefined();
  expect(output).toBe("exhausted\nfound\nexhausted\nseven\nyes 1\nyes 2\nno 3\n");
});

it.each(["wasmgc", "linear", "evaluated"] as const)(
  "resumes a generator in else without restarting its loop on %s",
  async (backend) => {
    const source = `from typing import Iterator
def values(n: int) -> Iterator[int]:
    for i in range(n):
        if i == 2:
            break
        yield i
    else:
        yield 10
    for j in [3, 4]:
        print(j)
    else:
        yield 20
    while n > 0:
        n -= 1
        yield n
    else:
        yield 30

print(list(values(0)))
print(list(values(3)))`;
    const { output, error } = await runPython(
      backend === "evaluated" ? evaluate(source) : compilePython(source, { backend }),
    );
    expect(error).toBeUndefined();
    expect(output).toBe("3\n4\n[10, 20, 30]\n3\n4\n[0, 1, 20, 2, 1, 0, 30]\n");
  },
);
