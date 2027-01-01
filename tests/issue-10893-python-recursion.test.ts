// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Recursion and frame events from CPython 3.14.6. Plain container cycles also checked on native Python. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python recursion and tracing on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("validates limits and unwinds repeated overflow at exactly the active frame limit", async () => {
    await check(
      String.raw`import sys
print(sys.getrecursionlimit())
class Index:
    def __index__(self): return 12
for n in [0,-5,1,1.5,2**40,Index()]:
    try: print(sys.setrecursionlimit(n),sys.getrecursionlimit())
    except Exception as e: print(type(e).__name__,e)
for op in (lambda:sys.getrecursionlimit(5),lambda:sys.setrecursionlimit(),lambda:sys.setrecursionlimit(1,2),lambda:sys.setrecursionlimit(limit=4)):
    try: op()
    except Exception as e: print(type(e).__name__,e)
calls=[]
def rec(n):
    calls.append(n)
    rec(n+1)
for _ in range(2):
    try: rec(1)
    except RecursionError as e: print(len(calls),str(e),sys.getrecursionlimit())
    calls.clear()
def outer():
    try: sys.setrecursionlimit(2)
    except RecursionError as e: print(e)
outer()
sys.setrecursionlimit(1000)
print(sys.getrecursionlimit())
`,
      `1000
ValueError recursion limit must be greater or equal than 1
ValueError recursion limit must be greater or equal than 1
RecursionError cannot set the recursion limit to 1 at the recursion depth 1: the limit is too low
TypeError 'float' object cannot be interpreted as an integer
OverflowError Python int too large to convert to C int
None 12
TypeError sys.getrecursionlimit() takes no arguments (1 given)
TypeError sys.setrecursionlimit() takes exactly one argument (0 given)
TypeError sys.setrecursionlimit() takes exactly one argument (2 given)
TypeError sys.setrecursionlimit() takes no keyword arguments
11 maximum recursion depth exceeded 12
11 maximum recursion depth exceeded 12
cannot set the recursion limit to 2 at the recursion depth 2: the limit is too low
1000
`,
    );
  });
  it("dispatches local callbacks, preserves discarded returns and disables failing traces", async () => {
    await check(
      String.raw`import sys
events=[]
def local(frame,event,arg):
    if event=='exception':
        arg=(arg[0].__name__, arg[2].tb_frame is frame)
    events.append((frame.f_code.co_name,event,frame.f_lineno,arg))
    return local
def trace(frame,event,arg):
    events.append((frame.f_code.co_name,event,frame.f_lineno,arg))
    return local
def f(n):
    n=n+1
    return n
def fail():
    raise ValueError('x')
print(sys.gettrace())
sys.settrace(trace)
print(sys.gettrace() is trace)
f(4)
try:
    fail()
except ValueError: pass
sys.settrace(None)
f(1)
print(events)
def bad(frame,event,arg): raise ValueError('trace failed')
sys.settrace(bad)
try: f(1)
except ValueError as exc: print(exc,sys.gettrace())
`,
      `None
True
[('f', 'call', 11, None), ('f', 'line', 12, None), ('f', 'line', 13, None), ('f', 'return', 13, 5), ('fail', 'call', 14, None), ('fail', 'line', 15, None), ('fail', 'exception', 15, ('ValueError', True)), ('fail', 'return', 15, None)]
trace failed None
`,
    );
  });
  it("catches recursive comparisons across standard library frames", async () => {
    await check(
      String.raw`from collections import UserList
import sys
a = UserList()
b = UserList()
a.append(b)
b.append(a)
limit = sys.getrecursionlimit()
try:
    sys.setrecursionlimit(24)
    for check in (lambda: a == b, lambda: a < b, lambda: a != b):
        try: check()
        except RecursionError as exc: print(type(exc).__name__)
    b.append(1)
    print(a == b, a != b)
finally:
    sys.setrecursionlimit(limit)
print(sys.getrecursionlimit())
`,
      `RecursionError
RecursionError
RecursionError
False True
1000
`,
    );
  });
  it("keeps identity and short circuits ahead of recursive container comparisons", async () => {
    await check(
      String.raw`a = []
b = []
a.append(a)
b.append(b)
x = {}
y = {}
x['x'] = x
y['x'] = y
for check in (lambda: a == b, lambda: a < b, lambda: x == y):
    try: check()
    except RecursionError as exc: print(type(exc).__name__)
print(a == a, x == x)
b.append(17)
print(a == b, a != b)
a.insert(0, 3)
b.insert(0, 4)
print(a < b)
`,
      `RecursionError
RecursionError
RecursionError
True True
False True
True
`,
    );
  });
  it("uses the last executed line and the local callback for a traced handler", async () => {
    await check(
      String.raw`import sys, gc
print(gc.isenabled(), gc.disable(), gc.isenabled())
print(gc.enable(), gc.isenabled())
events = []
def record(f, event, arg):
    valid = any(start <= f.f_lasti < end and line == f.f_lineno for start,end,line in f.f_code.co_lines())
    events.append((event,f.f_lineno,valid))
    return record
def inner():
    sys.settrace(record)
    sys._getframe().f_back.f_trace = record
    raise LookupError
def outer():
    try:
        inner()
    except LookupError:
        pass
outer()
sys.settrace(None)
print(events)
`,
      `True None False
None True
[('exception', 15, True), ('line', 16, True), ('line', 17, True), ('return', 17, True)]
`,
    );
  });
  it("keeps local line suppression separate from call and return events", async () => {
    await check(
      String.raw`import sys
events=[]
def trace(f,event,arg):
    events.append(event)
    f.f_trace_lines=False
    return trace
def run():
    x = 1
    return x
sys.settrace(trace)
run()
sys.settrace(None)
print(events)
`,
      "['call', 'return']\n",
    );
  });
  it("uses the supplied extension before deciding whether a test module is missing", async () => {
    const text = `import _testinternalcapi as api
print(api.answer)
`;
    const binary = compileEvaluatedPython(
      { name: "main.py", text },
      (name) => (name === "_testinternalcapi" ? { name: "_testinternalcapi.py", text: "answer = 42\n" } : undefined),
      { backend },
    );
    expect(await runPython(binary)).toMatchObject({ output: "42\n", error: undefined });
    await check(
      `import sys
try:
    import _testinternalcapi
except ModuleNotFoundError:
    print(sys._getframe().f_back is None)
`,
      "True\n",
    );
  });
});
