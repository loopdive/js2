// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython contextlib on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("unwinds callbacks once across suppression and a suspended manager", async () => {
    await check(
      `from contextlib import ExitStack, contextmanager, suppress
@contextmanager
def tag(name):
    print("enter", name)
    try: yield name
    finally: print("exit", name)
with ExitStack() as stack:
    stack.callback(print,"last")
    print(stack.enter_context(tag("first")))
    stack.enter_context(suppress(ValueError))
    stack.callback(print,"before suppression")
    raise ValueError("boom")
print("ok")
`,
      "enter first\nfirst\nbefore suppression\nexit first\nlast\nok\n",
    );
  });
  it("unwinds mixed async and sync callbacks in reverse order", async () => {
    await check(
      `from contextlib import AsyncExitStack,asynccontextmanager
@asynccontextmanager
async def tag(name):
    print("enter",name)
    try: yield name
    finally: print("exit",name)
async def example():
    async with AsyncExitStack() as stack:
        stack.callback(print, "last")
        print(await stack.enter_async_context(tag("tag")))
try: example().send(None)
except StopIteration: print("ok")
`,
      "enter tag\ntag\nexit tag\nlast\nok\n",
    );
  });
  it("rejects non-managers and transfers cleanup ownership", async () => {
    await check(
      `from contextlib import ExitStack, AsyncExitStack
with ExitStack() as stack:
    try: stack.enter_context(1)
    except TypeError: print("sync rejected")
    stack.callback(print, "closed")
    later = stack.pop_all()
print("transferred")
later.close()
later.close()
async def test():
    async with AsyncExitStack() as stack:
        try: await stack.enter_async_context(1)
        except TypeError: print("async rejected")
try: test().send(None)
except StopIteration: pass
`,
      "sync rejected\ntransferred\nclosed\nasync rejected\n",
    );
  });
  it("drops released arguments while a generator manager is running", async () => {
    await check(
      `from contextlib import contextmanager
import weakref
class Item: pass
@contextmanager
def check(item):
    ref = weakref.ref(item)
    item = None
    print(ref() is None)
    yield
with check(Item()): pass
`,
      "True\n",
    );
  });
  it("attributes an exit error to the context expression", async () => {
    await check(
      `class Broken:
    def __enter__(self): pass
    def __exit__(self, *exc): raise ValueError()
try:
    with (
        Broken(),
    ):
        pass
except ValueError as exc:
    print(exc.__traceback__.tb_lineno)
`,
      "6\n",
    );
  });
  it("restores the working directory", async () => {
    await check(
      `import os
from contextlib import chdir
print(os.getcwd())
with chdir('/tmp'):
    print(os.getcwd())
print(os.getcwd())
`,
      "/\n/tmp\n/\n",
    );
  });
});
