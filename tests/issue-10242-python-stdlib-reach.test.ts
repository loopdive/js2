// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10242. Run python3.14 -I stdlib-heaps.py > stdlib-heaps.txt to refresh CPython's answers. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import { finderFor, tryImport } from "./dogfood/python-stdlib-imports.js";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

describe.each(["wasmgc", "linear"] as const)("original Python modules on %s", (backend) => {
  const build = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  it("uses the original heapq without supplying a search path", async () => {
    const result = await runPython(build(read("fixtures/python/stdlib-heaps.py")));
    expect(result.error).toBeUndefined();
    expect(result.output).toBe(read("fixtures/python/stdlib-heaps.txt"));
  });

  it("keeps iterator identity and suspension across a caught exception", async () => {
    const result = await runPython(
      build(`def f(it):
    try:
        advance = it.__next__
        print(advance.__self__ is it)
        yield advance()
        yield next(it)
        yield advance()
    except StopIteration:
        print("done")
    yield from it
g = f(iter([3,5]))
print(next(g))
print(list(g))`),
    );
    expect(result.error).toBeUndefined();
    expect(result.output).toBe("True\n3\ndone\n[5]\n");
  });

  it("deletes by position through aliases and accepts path-like inputs", async () => {
    const result = await runPython(
      build(`import os
class Path:
    def __fspath__(self):
        return "sample"
class Bad:
    def __fspath__(self):
        return 2
data = "Mon Tue Wed".split()
alias = data
del data[0]
del data[-1]
print(alias, os.fspath(Path()), os.fspath("file"))
try: del data[1]
except IndexError: print("range")
for obj in [Bad(), 1]:
    try: os.fspath(obj)
    except TypeError: print("bad path")`),
    );
    expect(result.error).toBeUndefined();
    expect(result.output).toBe("['Tue'] sample file\nrange\nbad path\nbad path\n");
  });
});

it("keeps application modules ahead of the original fallback", async () => {
  const text = "import heapq\nprint(heapq.tag)";
  const find = finderFor(new Map([["heapq.py", "tag = 42"]]));
  expect((await runPython(compileEvaluatedPython({ name: "main.py", text }, find))).output).toBe("42\n");
});

it("separates resolution, initialization, missing lookups and API results", async () => {
  const sources = new Map([
    ["p/__init__.py", "base = 6"],
    ["p/sub.py", "from . import base\nvalue = base * 7"],
    ["broken.py", "raise ValueError('bad')"],
    ["coroutine.py", "async def f(): pass"],
    ["groups.py", "try: pass\nexcept* ValueError: pass"],
    ["generic.py", "class Box[T]: pass"],
    ["template.py", "x = t'hello'"],
    ["future.py", "from __future__ import barry_as_FLUFL; value = 2 <> 3"],
    ["unsupported.py", "compile('assert False', 'x', 'exec', optimize=1)"],
    ["placeholder.py", "import _unavailable"],
    ["colorsys.py", "raise ValueError('wrong source')"],
    ["bisect.py", read("../third_party/cpython/Lib/bisect.py")],
  ]);
  const find = finderFor(sources);
  const check = (file: string, expected?: string) =>
    tryImport(file, sources.get(file)!, find, "wasmgc", expected ? { code: "print(m.value)", expected } : undefined);
  expect(await check("p/sub.py", "42\n")).toMatchObject({
    status: "initialized",
    matched: true,
    loaded: ["p/__init__.py", "p/sub.py"],
  });
  expect(await check("p/sub.py", "43\n")).toMatchObject({ status: "initialized", matched: false, actual: "42\n" });
  expect(await check("broken.py")).toMatchObject({ status: "failed", error: "ValueError: bad" });
  expect(await check("coroutine.py")).toMatchObject({ status: "initialized" });
  expect(await check("groups.py")).toMatchObject({ status: "initialized" });
  expect(await check("generic.py")).toMatchObject({ status: "initialized" });
  expect(await check("template.py")).toMatchObject({ status: "initialized" });
  expect(await check("future.py", "True\n")).toMatchObject({ status: "initialized", matched: true });
  expect(await check("unsupported.py")).toMatchObject({ status: "refused" });
  expect(await check("placeholder.py")).toMatchObject({ status: "initialized", missing: ["_unavailable"] });
  expect(await tryImport("tag.py", "x = 0", () => ({ name: "tag.py", text: "x = 1" }), "linear")).toMatchObject({
    status: "shadowed",
  });
  expect(await check("colorsys.py")).toMatchObject({ status: "shadowed" });
  expect(await check("bisect.py")).toMatchObject({ status: "initialized", source: "identical bundle" });
});
