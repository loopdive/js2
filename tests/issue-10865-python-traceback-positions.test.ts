// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python traceback positions on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("points __init__, __iter__ and __next__ failures at the iterable", async () => {
    await check(
      String.raw`import traceback
class Broken:
    def __init__(self, mode):
        if mode == "init": raise ValueError(mode)
        self.mode = mode
    def __iter__(self):
        if self.mode == "iter": raise ValueError(self.mode)
        return self
    def __next__(self): raise ValueError(self.mode)

def visit(mode):
    try:
        for x in Broken(mode):
            pass
    except Exception as err:
        return err.__traceback__
for mode in ("init", "iter", "next"):
    tb = visit(mode)
    print(tb.tb_lineno, tb.tb_frame.f_code.co_name)
    for f in traceback.extract_tb(tb):
        print(f.name, f.lineno, f.end_lineno, f.colno, f.end_colno, f.line)
`,
      '13 visit\nvisit 13 13 17 29 for x in Broken(mode):\n__init__ 4 4 27 49 if mode == "init": raise ValueError(mode)\n13 visit\nvisit 13 13 17 29 for x in Broken(mode):\n__iter__ 7 7 32 59 if self.mode == "iter": raise ValueError(self.mode)\n13 visit\nvisit 13 13 17 29 for x in Broken(mode):\n__next__ 9 9 24 51 def __next__(self): raise ValueError(self.mode)\n',
    );
  });
  it("counts UTF-8 bytes and preserves the end of multiline calls", async () => {
    await check(
      String.raw`import traceback
def fail():
    return "😸", 17 // 0
def call():
    try:
        return fail(
        )
    except Exception as err:
        return err.__traceback__
tb = call()
for frame in traceback.extract_tb(tb):
    print(frame.name, frame.lineno, frame.end_lineno, frame.colno, frame.end_colno, frame.line)
`,
      'call 6 7 15 9 return fail(\nfail 3 3 19 26 return "😸", 17 // 0\n',
    );
  });
  it("carries the receiver and name on missing attributes", async () => {
    await check(
      String.raw`import traceback
def attr(x):
    return x.missing
try:
    attr(None)
except Exception as exc:
    print(type(exc).__name__,exc.name,exc.obj)
    print([(f.name,f.lineno,f.end_lineno,f.colno,f.end_colno,f.line) for f in traceback.extract_tb(exc.__traceback__)])
`,
      "AttributeError missing None\n[('<module>', 5, 5, 4, 14, 'attr(None)'), ('attr', 3, 3, 11, 20, 'return x.missing')]\n",
    );
  });
  it("defers source lookups through the original linecache loader", async () => {
    await check(
      String.raw`import linecache
class Loader:
    def get_source(self, name):
        print("read",name)
        return "a\n😸\r\nb"
g = {"__loader__": Loader(), "__name__": "eg"}
print(linecache.lazycache("scheme://module.py", g))
linecache.checkcache()
print(linecache.getlines("scheme://module.py"))
linecache.checkcache("scheme://module.py")
print(linecache.getline("scheme://module.py", 2))
`,
      "True\nread eg\n['a\\n', '😸\\n', 'b\\n']\n😸\n\n",
    );
  });
  it("refreshes cached virtual source after a rewrite and unlink", async () => {
    await check(
      String.raw`import linecache, os
name = "/tmp/x.py"
with open(name, "w", encoding="utf-8") as f: f.write("a\nb")
print(linecache.getlines(name))
with open(name, "w", encoding="utf-8") as f: f.write("ccc")
linecache.checkcache(name)
print(linecache.getlines(name))
os.unlink(name)
linecache.checkcache()
print(linecache.getlines(name))
`,
      "['a\\n', 'b\\n']\n['ccc\\n']\n[]\n",
    );
  });
  it("constructs traceback links and breaks a re-raised context cycle", async () => {
    await check(
      String.raw`import sys, types
from types import TracebackType
try:
    1 / 0
except ZeroDivisionError as first:
    tb = first.__traceback__
    clone = TracebackType(tb_next=tb, tb_frame=tb.tb_frame, tb_lasti=tb.tb_lasti, tb_lineno=tb.tb_lineno)
    print(clone.tb_frame is sys._getframe(), clone.tb_next is tb)
    try:
        try:
            raise IndexError().with_traceback(clone)
        finally:
            raise
    except IndexError as second:
        print(second.__context__ is first, second.__traceback__.tb_next is clone)
        try:
            raise first
        except ZeroDivisionError as again:
            print(again is first, again.__context__ is second, second.__context__)
`,
      "True True\nTrue True\nTrue True None\n",
    );
  });
});
