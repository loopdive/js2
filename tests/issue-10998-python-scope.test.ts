// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython import scopes on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("rejects wildcards inside nested and unreachable local scopes", async () => {
    await check(
      String.raw`for source in (
    'def f(): from sys import *',
    'class C:\n    from ..pkg import *',
    'def outer():\n    def inner():\n        from . import *\n    return inner',
    'async def f():\n    if False: from absent import *',
    'if True:\n    def f():\n        try: pass\n        finally: from math import *',
    'def f():\n    from café import *  # comment\n',
    'def f():\n    from sys import \\\n        *\n',
    'def f(): x = 1; from sys import *; y = 2',
):
    try:
        compile(source, 'scope.py', 'exec')
    except SyntaxError as e:
        print(e.msg, e.filename, e.lineno, e.offset, e.end_lineno, e.end_offset, e.text, len(e.args))
`,
      `import * only allowed at module level scope.py 1 26 1 27 None 1
import * only allowed at module level scope.py 2 23 2 24 None 1
import * only allowed at module level scope.py 3 23 3 24 None 1
import * only allowed at module level scope.py 2 34 2 35 None 1
import * only allowed at module level scope.py 4 35 4 36 None 1
import * only allowed at module level scope.py 2 23 2 24 None 1
import * only allowed at module level scope.py 3 9 3 10 None 1
import * only allowed at module level scope.py 1 33 1 34 None 1
`,
    );
  });
  it("accepts module suites, explicit local imports and dynamic module code", async () => {
    await check(
      String.raw`for source in ('from math import *', 'if 1: from math import *', 'try: pass\nexcept: from math import *', 'class C:\n    from math import sqrt as f', 'def f(): from math import sqrt as sqrt', 'def f():\n    exec("from math import *")'):
    compile(source, 'ok.py', 'exec')
    print("ok")
g = {}
exec("if True:\n    from math import *", g)
print(g["sqrt"](81))
`,
      `ok
ok
ok
ok
ok
ok
9.0
`,
    );
  });
  it("tracks multibyte and multiline alias ranges in the AST", async () => {
    await check(
      String.raw`import ast
for text in ('from . import *', 'from ..pkg import a as a, b', 'from café import (\n    naïve as local,\n    other,\n)', 'from sys import *; pass'):
    tree = ast.parse(text)
    stmt = tree.body[0]
    print(stmt.module, stmt.level, stmt.lineno, stmt.col_offset, stmt.end_lineno, stmt.end_col_offset)
    for a in stmt.names:
        print(a.name, a.asname, a.lineno, a.col_offset, a.end_lineno, a.end_col_offset)
t = compile("def f():\n    from sys import *", "file.py", "exec", ast.PyCF_ONLY_AST)
print(t.body[0].body[0].names[0].name)
`,
      `None 1 1 0 1 15
* None 1 14 1 15
pkg 2 1 0 1 27
a a 1 18 1 24
b None 1 26 1 27
café 0 1 0 4 1
naïve local 2 4 2 19
other None 3 4 3 9
sys 0 1 0 1 17
* None 1 16 1 17
*
`,
    );
  });
  it("reports the first conflicting declaration in source order", async () => {
    await check(
      String.raw`for source in (
    'def f():\n    from __future__ import *',
    'from __future__ import *',
    'def f():\n    from sys import *\n    global x',
    'def f():\n    x = 1\n    global x\n    from sys import *',
    'def f():\n    from sys import *\n    x = 1\n    global x',
    'def f():\n    nonlocal x\n    from sys import *',
    'def f():\n    global x\n    from . import *\n    x = 1',
):
    try:
        exec(source)
    except SyntaxError as e:
        print(e.msg, e.lineno, e.offset, e.end_offset)
`,
      `import * only allowed at module level 2 28 29
future feature * is not defined 1 24 25
import * only allowed at module level 2 21 22
name 'x' is assigned to before global declaration 3 5 13
import * only allowed at module level 2 21 22
import * only allowed at module level 3 21 22
import * only allowed at module level 3 19 20
`,
    );
  });
  it("keeps comma-separated imports together and preserves explicit aliases", async () => {
    await check(
      String.raw`import ast
for text in ('import os, sys as sys, a.b as c', 'import a.b', 'from __future__ import annotations', 'from .nested import (foo, bar as bar,)'):
    root = ast.parse(text)
    print(len(root.body))
    stmt = root.body[0]
    print(stmt.lineno, stmt.col_offset, stmt.end_lineno, stmt.end_col_offset)
    for a in stmt.names:
        print(a.name, a.asname, a.lineno, a.col_offset, a.end_lineno, a.end_col_offset)
`,
      `1
1 0 1 31
os None 1 7 1 9
sys sys 1 11 1 21
a.b c 1 23 1 31
1
1 0 1 10
a.b None 1 7 1 10
1
1 0 1 34
annotations None 1 23 1 34
1
1 0 1 38
foo None 1 21 1 24
bar bar 1 26 1 36
`,
    );
  });
  it("distinguishes late future imports from unknown features", async () => {
    await check(
      String.raw`for text in ('from __future__ import *', 'x=0; from __future__ import *','if 1: from __future__ import *','def f(): from __future__ import annotations', 'class C: from __future__ import annotations', 'def f(): from __future__ import *','def f(): from __future__ import braces','if 1: from __future__ import annotations'):
    try:
        compile(text,'example.py','exec')
    except SyntaxError as e:
        print(e.msg, e.lineno, e.offset, e.end_offset)
    else:
        print("ok")
`,
      `future feature * is not defined 1 24 25
from __future__ imports must occur at the beginning of the file 1 6 30
from __future__ imports must occur at the beginning of the file 1 7 31
from __future__ imports must occur at the beginning of the file 1 10 44
from __future__ imports must occur at the beginning of the file 1 10 44
import * only allowed at module level 1 33 34
from __future__ imports must occur at the beginning of the file 1 10 39
from __future__ imports must occur at the beginning of the file 1 7 41
`,
    );
  });
  it("retains class-private identifiers before name mangling", async () => {
    await check(
      String.raw`import ast
for text in ('class C:\n    from mod import *', 'class C:\n    from mod import __x as __a', 'class C:\n    import __x as __a'):
    cls = ast.parse(text).body[0]
    stmt = cls.body[0]
    a = stmt.names[0]
    print(cls.name, cls.lineno, cls.col_offset, cls.end_lineno, cls.end_col_offset)
    print(a.name, a.asname, a.lineno, a.col_offset, a.end_lineno, a.end_col_offset)
`,
      `C 1 0 2 21
* None 2 20 2 21
C 1 0 2 30
__x __a 2 20 2 30
C 1 0 2 21
__x __a 2 11 2 21
`,
    );
  });
  it("checks future features at the module prefix when parsing ASTs", async () => {
    await check(
      String.raw`import ast
for text in ('from __future__ import annotations\nfrom __future__ import missing', 'from __future__ import *', 'def f(): from __future__ import *', 'class C: from __future__ import braces', 'if 1: from __future__ import annotations', 'x=1; from __future__ import unknown', 'from __future__ import missing', 'def f(): from __future__ import unknown', 'from __future__ import annotations'):
    try:
        stmt = ast.parse(text).body[0]
        print(type(stmt).__name__)
    except SyntaxError as e:
        print(e.msg, e.lineno, e.offset, e.end_offset)
`,
      `future feature missing is not defined 2 24 31
future feature * is not defined 1 24 25
FunctionDef
ClassDef
If
Assign
future feature missing is not defined 1 24 31
FunctionDef
ImportFrom
`,
    );
  });
  it("reports declaration columns in UTF-8 bytes", async () => {
    await check(
      String.raw`for source in ('def f(): café=1; global café', 'def f(): nonlocal naïve', 'def f(): s="😀"; from . import *', 'def f(): π=1; global π', 'from __future__ import café', 'π=1; from __future__ import annotations'):
    try:
        compile(source, 's.py', 'exec')
    except SyntaxError as e:
        print(e.msg, e.lineno, e.offset, e.end_offset)
`,
      `name 'café' is assigned to before global declaration 1 19 31
no binding for nonlocal 'naïve' found 1 10 25
import * only allowed at module level 1 34 35
name 'π' is assigned to before global declaration 1 16 25
future feature café is not defined 1 24 29
from __future__ imports must occur at the beginning of the file 1 7 41
`,
    );
  });
});
