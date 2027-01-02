// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the embedded CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Starred parameter annotations on %s", (backend) => {
  async function check(text: string, output: string) {
    const program = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(program)).toMatchObject({ output, error: undefined });
  }
  it("delays annotation iteration and caches the result", async () => {
    await check(
      `events=[]
class Seq:
    def __iter__(self):
        events.append("iter")
        yield int
def f(*args: *Seq(), opt:str="ok"): pass
print(events)
print(f.__annotations__)
print(f.__annotations__,events)
def g(*args: *tuple[int, str]): pass
print(g.__annotations__)
`,
      "[]\n{'args': <class 'int'>, 'opt': <class 'str'>}\n{'args': <class 'int'>, 'opt': <class 'str'>} ['iter']\n{'args': *tuple[int, str]}\n",
    );
  });
  it("preserves the star when annotations are postponed", async () => {
    await check(
      `from __future__ import annotations
def f(*a: *Ts, x:tuple[*Ts]): pass
print(f.__annotations__)
`,
      "{'a': '*Ts', 'x': 'tuple[*Ts,]'}\n",
    );
  });
  it("retries a failed annotation and distinguishes exact containers from iterators", async () => {
    await check(
      `def f(*args: *items): pass
for items in [(), [1,2], 42, iter([1,2,3]), ('done',)]:
    try: print(f.__annotations__)
    except (ValueError,TypeError) as e: print(type(e).__name__,e)
`,
      "ValueError not enough values to unpack (expected 1, got 0)\nValueError too many values to unpack (expected 1, got 2)\nTypeError cannot unpack non-iterable int object\nValueError too many values to unpack (expected 1)\n{'args': 'done'}\n",
    );
  });
  it("requires a variadic positional parameter without a default", async () => {
    await check(
      `for code in ["def f(*args: *b=()): pass","def f(a: *b): pass","def f(**kw: *b): pass","def f(*args: *b, arg1: int = 2): pass"]:
    try:
        exec(code)
        print('ok')
    except SyntaxError as e: print(e.msg)
`,
      "invalid syntax\ninvalid syntax\ninvalid syntax\nok\n",
    );
  });
  it("retains the star and source range in the AST", async () => {
    await check(
      `import ast
node=ast.parse("def f(*args: *Ts): pass").body[0].args.vararg.annotation
print(type(node).__name__,node.value.id, type(node.ctx).__name__)
print(node.lineno,node.col_offset,node.end_lineno,node.end_col_offset)
`,
      "Starred Ts Load\n1 13 1 16\n",
    );
  });
  it("consumes at most two values and preserves errors from iteration", async () => {
    await check(
      `class NoneGiven: pass
class Broken:
    def __iter__(self): raise TypeError("user")
class Many:
    def __iter__(self):
        print('first')
        yield 1
        print('second')
        yield 2
        print('third')
        yield 3
def f(*args: *items): pass
for items in [NoneGiven(),Broken(),Many(),[1]]:
    try: print(f.__annotations__)
    except (ValueError,TypeError) as e: print(e)
`,
      "cannot unpack non-iterable NoneGiven object\nuser\nfirst\nsecond\ntoo many values to unpack (expected 1)\n{'args': 1}\n",
    );
  });
  it("shares assignment diagnostics and keeps user TypeError messages", async () => {
    await check(
      `class Empty: pass
class Broken:
    def __iter__(self): raise TypeError("in __iter__")
for thing in (None, 42, Empty(), Broken(), (1,), [1,2], iter([1,2,3])):
    try:
        x, = thing
        print("got", x)
    except (TypeError, ValueError) as e:
        print(type(e).__name__, e)
`,
      "TypeError cannot unpack non-iterable NoneType object\nTypeError cannot unpack non-iterable int object\nTypeError cannot unpack non-iterable Empty object\nTypeError in __iter__\ngot 1\nValueError too many values to unpack (expected 1, got 2)\nValueError too many values to unpack (expected 1)\n",
    );
  });
  it("captures local variables and evaluates the annotation only once", async () => {
    await check(
      `def factory():
    events=[]
    def content():
        events.append("called")
        return [float]
    def f(*x: *content()): pass
    return (events,f)
log,f=factory()
print(log)
print(f.__annotations__,log)
print(f.__annotations__,log)
`,
      "[]\n{'x': <class 'float'>} ['called']\n{'x': <class 'float'>} ['called']\n",
    );
  });
  it("spells starred and single-element subscription keys", async () => {
    await check(
      `from __future__ import annotations
def f(*args: *tuple[int, str], x:tuple[int,], y:tuple[()], z:tuple[(*Ts,)]): pass
print(f.__annotations__)
`,
      "{'args': '*tuple[int, str]', 'x': 'tuple[int,]', 'y': 'tuple[()]', 'z': 'tuple[*Ts,]'}\n",
    );
  });
});
