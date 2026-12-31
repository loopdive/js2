// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

// Outputs checked with the pinned CPython 3.14.6 WASI build.
describe.each(["linear", "wasmgc"] as const)("Python global and nonlocal declarations on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("diagnoses conflicting global declarations even across dead code", async () => {
    await check(
      `for source in ("def f(x):\\n    global x", "x=1; global x", "def f():\\n    print(x)\\n    global x", "def f():\\n    x: int\\n    global x", "def f():\\n    if False: x=1\\n    global x", "def f():\\n    a=[(x:=i) for i in []]\\n    global x", "def f():\\n    global x\\n    x: int = 0"):
    try: compile(source, 't', 'exec')
    except SyntaxError as e: print(e.msg, e.lineno, e.offset, e.end_offset)
`,
      "name 'x' is parameter and global 2 5 13\nname 'x' is assigned to before global declaration 1 6 14\nname 'x' is used prior to global declaration 3 5 13\nannotated name 'x' can't be global 3 5 13\nname 'x' is assigned to before global declaration 3 5 13\nname 'x' is assigned to before global declaration 3 5 13\nannotated name 'x' can't be global 3 5 15\n",
    );
  });
  it("validates nonlocal names against enclosing functions and type parameters", async () => {
    await check(
      `for source in ("nonlocal x", "def f():\\n    nonlocal x", "def f(x):\\n    nonlocal x", "def f():\\n    global x\\n    nonlocal x", "def f[T]():\\n    nonlocal T", "def f():\\n    x=1\\n    nonlocal x", "def f():\\n    x: int\\n    nonlocal x", "def f():\\n    print(x)\\n    nonlocal x"):
    try: compile(source, 't', 'exec')
    except SyntaxError as e: print(e.msg, e.lineno, e.offset, e.end_offset)
`,
      "nonlocal declaration not allowed at module level 1 1 11\nno binding for nonlocal 'x' found 2 5 15\nname 'x' is parameter and nonlocal 2 5 15\nname 'x' is nonlocal and global 2 5 13\nnonlocal binding not allowed for type parameter 'T' 2 5 15\nname 'x' is assigned to before nonlocal declaration 3 5 15\nannotated name 'x' can't be nonlocal 3 5 15\nname 'x' is used prior to nonlocal declaration 3 5 15\n",
    );
  });
  it("keeps comprehension targets local and finds cells across intermediate scopes", async () => {
    await check(
      `x = 0
def f():
    def inner(x):
        return x
    a = [x for x in range(3)]
    global x
    x = inner(a[1])
f()
print(x)
def outer():
    def middle():
        def g():
            nonlocal x
            x = 7
        return g
    x = 5
    middle()()
    return x
print(outer(), x)
`,
      "1\n7 1\n",
    );
  });
  it("applies declarations to the whole function or class before branching", async () => {
    await check(
      `x=1
def f():
    if False:
        global x
    x=2
f()
print(x)
def outer():
    x=3
    def inner():
        if False: nonlocal x
        x=4
    inner()
    return x
print(outer())
class C:
    if False: global x
    x = 5
print(x,hasattr(C,'x'))
`,
      "2\n4\n5 False\n",
    );
  });
  it("distinguishes function bodies, default expressions, annotations and imports", async () => {
    await check(
      `for src in ("def f():\\n    import x\\n    global x", "def f():\\n    from mod import x\\n    global x","def f():\\n    a=[x for x in y]\\n    global x", "def f():\\n    def g(): print(x)\\n    global x", "def f():\\n    def g(a=x): pass\\n    global x", "def f():\\n    def g(a:x): pass\\n    global x", "def f():\\n    del x\\n    global x"):
    try: compile(src, "x", "exec"); print("ok")
    except SyntaxError as e: print(e.msg)
`,
      "ok\nok\nok\nok\nname 'x' is used prior to global declaration\nok\nname 'x' is assigned to before global declaration\n",
    );
  });
});
