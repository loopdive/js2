// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python coroutines on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("retains evaluated operands and short circuits across await", async () => {
    await check(
      `import inspect
log = []
def mark(n):
    log.append(n)
    return n
class Pause:
    def __await__(self):
        reply = yield "pending"
        return reply
async def add():
    x = mark(1) + await Pause() + mark(3)
    return x, False and await Pause(), mark(4) < await Pause() < mark(9)
c = add()
print(inspect.getcoroutinestate(c), log)
print(c.send(None), log)
print(inspect.getcoroutinestate(c), c.cr_await is not None)
print(c.send(5), log)
try:
    c.send(7)
except StopIteration as e:
    print(e.value, log)
print(inspect.getcoroutinestate(c), c.cr_frame)
try:
    c.send(None)
except RuntimeError as e:
    print(str(e))
`,
      "CORO_CREATED []\npending [1]\nCORO_SUSPENDED True\npending [1, 3, 4]\n(9, False, True) [1, 3, 4, 9]\nCORO_CLOSED None\ncannot reuse already awaited coroutine\n",
    );
  });
  it("forwards throw through nested delegates and restores the active exception", async () => {
    await check(
      `class Pause:
    def __await__(self):
        yield "stop"
async def inner():
    try:
        await Pause()
    except LookupError as e:
        print("caught", str(e))
        await Pause()
        raise
    finally:
        print("inner done")
async def outer():
    try:
        return await inner()
    finally:
        print("outer done")
w = outer().__await__()
print(next(w))
print(w.throw(KeyError("x")))
try:
    raise ValueError("outside")
except ValueError as e:
    print(str(e))
try:
    next(w)
except KeyError as e:
    print(str(e))
`,
      "stop\ncaught 'x'\nstop\noutside\ninner done\nouter done\n'x'\n",
    );
  });
  it("drives asynchronous iterators, default values and lazy comprehensions", async () => {
    await check(
      `async def numbers():
    try:
        received = yield 1
        yield received
        yield 3
    finally:
        print("closed")
async def total():
    g = numbers()
    print(aiter(g) is g, await anext(g))
    print(await g.asend(9))
    rest = (n*n async for n in g)
    print([x async for x in rest if x > 0])
    print(await anext(g, "end"))
    async for n in g:
        print("unexpected")
    else:
        print("empty")
try:
    total().send(None)
except StopIteration as e:
    print(e.value)
`,
      "True 1\n9\nclosed\n[9]\nend\nempty\nNone\n",
    );
  });
  it("runs the original asynccontextmanager and closes generators on return", async () => {
    await check(
      `from contextlib import asynccontextmanager, aclosing
@asynccontextmanager
async def manager():
    print("enter")
    try:
        yield 5
    finally:
        print("exit")
async def items():
    try:
        yield 8
    finally:
        print("released")
async def work():
    async with manager() as n, aclosing(items()) as source:
        return n + await anext(source)
try:
    work().send(None)
except StopIteration as e:
    print(e.value)
`,
      "enter\nreleased\nexit\n13\n",
    );
  });
  it("keeps coroutine wrappers distinct and rejects copying live execution state", async () => {
    await check(
      `import copy
async def run():
    pass
c = run()
w = c.__await__()
print(iter(w) is w, hasattr(w, "cr_frame"), hasattr(w, "__await__"))
for obj in (c, w):
    try:
        copy.copy(obj)
    except TypeError as e:
        print(str(e))
w.close()
print(c.cr_frame)
`,
      "True False False\ncannot pickle 'coroutine' object\ncannot pickle 'coroutine_wrapper' object\nNone\n",
    );
  });
  it("forwards send and generator return values via yield from", async () => {
    await check(
      `def child():
    try:
        x = yield 1
        return x + 3
    finally:
        print("finally")
def parent():
    out = yield from child()
    yield out
x = parent()
print(next(x))
print(x.send(4))
x.close()
y = parent()
print(next(y))
y.close()
`,
      "1\nfinally\n7\n1\nfinally\n",
    );
  });
  it("suspends in assertions and resolves the message only on failure", async () => {
    await check(
      `async def check(n):
    print(n)
    return n
async def run():
    assert await check(7), await check("unused")
    assert await check(0), await check("failed")
try:
    run().send(None)
except AssertionError as error:
    print(str(error))
`,
      "7\n0\nfailed\nfailed\n",
    );
  });
  it.each([
    ["async def f():\n    yield from [1]\n", "'yield from' inside async function"],
    ["async def f():\n    if False: return 5\n    yield 1\n", "'return' with value in async generator"],
    ["async def f():\n    def g(): return await f()\n", "'await' outside async function"],
    ["async def f():\n    return lambda: await f()\n", "'await' outside async function"],
    ["print([x async for x in xs])\n", "asynchronous comprehension outside"],
  ])("rejects illegal suspension contexts in %s", (source, message) => {
    expect(() => compile(source)).toThrow(message);
  });
});
