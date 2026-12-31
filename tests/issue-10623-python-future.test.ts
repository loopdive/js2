// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

// Outputs checked with the pinned CPython 3.14.6 WASI build.
describe.each(["linear", "wasmgc"] as const)("Python compiler flags on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("retains explicit compiler flags in module and nested code without turning mandatory imports back on", async () => {
    await check(
      `import __future__
for name in __future__.all_feature_names:
    flag = getattr(__future__,name).compiler_flag
    c = compile("def f(): pass", "abc", "exec", flag)
    ns = {}
    exec(c,ns)
    print(name, flag, c.co_flags, ns["f"].__code__.co_flags, compile("from __future__ import " + name,"abc","exec").co_flags)
`,
      "nested_scopes 16 0 3 0\ngenerators 0 0 3 0\ndivision 131072 131072 131075 0\nabsolute_import 262144 262144 262147 0\nwith_statement 524288 524288 524291 0\nprint_function 1048576 1048576 1048579 0\nunicode_literals 2097152 2097152 2097155 0\nbarry_as_FLUFL 4194304 4194304 4194307 4194304\ngenerator_stop 8388608 8388608 8388611 0\nannotations 16777216 16777216 16777219 16777216\n",
    );
  });
  it("inherits the active comparison grammar and respects dont_inherit", async () => {
    await check(
      `from __future__ import barry_as_FLUFL
def f():
    print(eval('2 <> 3'))
    print(compile('2 <> 3','x','eval').co_flags)
    print(compile('2 != 3','x','eval',dont_inherit=True).co_flags)
print(f.__code__.co_flags)
f()
print(1 <> 0, '!=', f'{2 <> 2}')
`,
      "4194307\nTrue\n4194304\n0\nTrue != False\n",
    );
  });
  it("honors the comparison grammar in parsed expressions, chains and f-string fields", async () => {
    await check(
      `import __future__
flag = __future__.CO_FUTURE_BARRY_AS_BDFL
for s in ('2 <> 3', '2 != 3', '1 <> 2 <> 3', "f'{2 <> 3}'", "f'{2 != 3}'", "'!='", "'<>'", '1 < > 1', '1 <\\\\\\n> 2'):
    try:
        code = compile(s, 'expr', 'eval', flag)
        print(repr(s), eval(code))
    except SyntaxError as e:
        print(repr(s), e.msg, e.lineno, e.offset, repr(e.text))
`,
      "'2 <> 3' True\n'2 != 3' with Barry as BDFL, use '<>' instead of '!=' 1 3 '2 != 3'\n'1 <> 2 <> 3' True\n\"f'{2 <> 3}'\" True\n\"f'{2 != 3}'\" with Barry as BDFL, use '<>' instead of '!=' 1 6 \"f'{2 != 3}'\"\n\"'!='\" !=\n\"'<>'\" <>\n'1 < > 1' invalid syntax 1 5 '1 < > 1'\n'1 <\\\\\\n> 2' invalid syntax 2 1 '> 2'\n",
    );
  });
  it("keeps parser errors distinct from compile-time validation errors", async () => {
    await check(
      `ns = {}
exec(compile("def f(): return compile('2 <> 3', 'x', 'eval').co_flags", 'x', 'exec',0x400000),ns)
print(ns['f'](),compile("2 != 3", 'x', 'eval').co_flags)
for s in ('x=1; from __future__ import annotations','from __future__ import unknown','from __future__ import braces','from __future__ import *'):
    try: compile(s,'x','exec')
    except SyntaxError as e: print(e.args)
`,
      "4194304 0\n('from __future__ imports must occur at the beginning of the file',)\n('future feature unknown is not defined',)\n('not a chance',)\n('future feature * is not defined',)\n",
    );
  });
  it("checks the flag mask, integer type and C int width", async () => {
    await check(
      `for flag in (1, -1, 16, 256, 65536, 2147483648, 'a', 1.2):
    try: print(flag,compile('', 'a', 'exec', flags=flag).co_flags)
    except Exception as e: print(flag, type(e).__name__, str(e))`,
      "1 ValueError compile(): unrecognised flags\n-1 ValueError compile(): unrecognised flags\n16 0\n256 ValueError compile(): unrecognised flags\n65536 ValueError compile(): unrecognised flags\n2147483648 OverflowError Python int too large to convert to C int\na TypeError 'str' object cannot be interpreted as an integer\n1.2 TypeError 'float' object cannot be interpreted as an integer\n",
    );
  });
  it("uses the same grammar for the original ast module", async () => {
    await check(
      `import ast
c=compile("a <> b","x","eval",0x400000 | ast.PyCF_ONLY_AST)
print(type(c.body).__name__, type(c.body.ops[0]).__name__)
`,
      "Compare NotEq\n",
    );
  });
  it("stores postponed annotations in the module dictionary", async () => {
    await check(
      `from __future__ import annotations
x: int
y: Missing = 42
print(__annotations__)
def f(z: int): pass
print(f.__annotate__(1) is f.__annotations__)
`,
      "{'x': 'int', 'y': 'Missing'}\nFalse\n",
    );
  });
  it("attaches source lines and end positions to invalid comparisons", async () => {
    await check(
      `for mode in ("exec", "eval", "single"):
    for flag, text in ((0, "'ä' <> 1"), (0x400000, "2 != 3")):
        try: compile(text, "path/source.py", mode, flags=flag)
        except SyntaxError as e: print(e.msg, e.filename, e.lineno, e.offset, e.end_lineno, e.end_offset, repr(e.text))
`,
      "invalid syntax path/source.py 1 5 1 7 \"'ä' <> 1\\n\"\nwith Barry as BDFL, use '<>' instead of '!=' path/source.py 1 3 1 5 '2 != 3\\n'\ninvalid syntax path/source.py 1 5 1 7 \"'ä' <> 1\"\nwith Barry as BDFL, use '<>' instead of '!=' path/source.py 1 3 1 5 '2 != 3'\ninvalid syntax path/source.py 1 5 1 7 \"'ä' <> 1\"\nwith Barry as BDFL, use '<>' instead of '!=' path/source.py 1 3 1 5 '2 != 3'\n",
    );
  });
  it("distinguishes postponed class and function annotations", async () => {
    await check(
      `from __future__ import annotations
def f(a: unresolved, b: list[int]) -> 'int': pass
class C:
    x: list[Missing]
print(f.__annotate__(1), f.__annotations__, C.__annotate__, C.__annotations__)
try: f.__annotate__(4)
except NotImplementedError: print('unsupported format')
`,
      "{'a': 'unresolved', 'b': 'list[int]', 'return': \"'int'\"} {'a': 'unresolved', 'b': 'list[int]', 'return': \"'int'\"} None {'x': 'list[Missing]'}\nunsupported format\n",
    );
  });
});
