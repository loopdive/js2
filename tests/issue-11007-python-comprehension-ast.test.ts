// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython comprehension ASTs and scopes on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("builds all four ASDL forms with nested clauses, filters and target contexts", async () => {
    await check(
      String.raw`import ast
for text in ['[x for x in xs if x]', '{x for x in items if x > 2 if not f(x)}', '{k: v for k, v in rows}', 'sum(i for row in rows for i in row)', '[key for (key, *rest) in xs]']:
    print(ast.dump(ast.parse(text, mode='eval').body))
`,
      `ListComp(elt=Name(id='x', ctx=Load()), generators=[comprehension(target=Name(id='x', ctx=Store()), iter=Name(id='xs', ctx=Load()), ifs=[Name(id='x', ctx=Load())], is_async=0)])
SetComp(elt=Name(id='x', ctx=Load()), generators=[comprehension(target=Name(id='x', ctx=Store()), iter=Name(id='items', ctx=Load()), ifs=[Compare(left=Name(id='x', ctx=Load()), ops=[Gt()], comparators=[Constant(value=2)]), UnaryOp(op=Not(), operand=Call(func=Name(id='f', ctx=Load()), args=[Name(id='x', ctx=Load())]))], is_async=0)])
DictComp(key=Name(id='k', ctx=Load()), value=Name(id='v', ctx=Load()), generators=[comprehension(target=Tuple(elts=[Name(id='k', ctx=Store()), Name(id='v', ctx=Store())], ctx=Store()), iter=Name(id='rows', ctx=Load()), is_async=0)])
Call(func=Name(id='sum', ctx=Load()), args=[GeneratorExp(elt=Name(id='i', ctx=Load()), generators=[comprehension(target=Name(id='row', ctx=Store()), iter=Name(id='rows', ctx=Load()), is_async=0), comprehension(target=Name(id='i', ctx=Store()), iter=Name(id='row', ctx=Load()), is_async=0)])])
ListComp(elt=Name(id='key', ctx=Load()), generators=[comprehension(target=Tuple(elts=[Name(id='key', ctx=Store()), Starred(value=Name(id='rest', ctx=Store()), ctx=Store())], ctx=Store()), iter=Name(id='xs', ctx=Load()), is_async=0)])
`,
    );
  });
  it("counts UTF-8 bytes and preserves generator and tuple delimiters", async () => {
    await check(
      String.raw`import ast
for text in ['sum(ä for ä in t)', 'f(  x for x in y )', 'f( (x for x in y) )', '{k: v for k, v in rows}', '[a\n for a, *b in xs\n if a]']:
    node = ast.parse(text, mode='eval').body
    if isinstance(node, ast.Call):
        node = node.args[0]
    target = node.generators[0].target
    for part in (node, target):
        print(type(part).__name__, part.lineno, part.col_offset, part.end_lineno, part.end_col_offset)
`,
      `GeneratorExp 1 3 1 19
Name 1 11 1 13
GeneratorExp 1 1 1 18
Name 1 10 1 11
GeneratorExp 1 3 1 17
Name 1 10 1 11
DictComp 1 0 1 23
Tuple 1 10 1 14
ListComp 1 0 3 6
Tuple 2 5 2 10
`,
    );
  });
  it("builds async ASTs without executing the scope checks of compile", async () => {
    await check(
      String.raw`import ast
for text in ['[await f(x) async for x in xs if await g(x)]', '(x async for x in xs for y in x)', '{a: b async for a, b in t}', '{y for x in t async for y in x}']:
    node = compile(text, '<a>', 'eval', ast.PyCF_ONLY_AST)
    print(ast.dump(node.body))
    try:
        compile(text, '<a>', 'eval')
    except SyntaxError as e:
        print(e.msg)
`,
      `ListComp(elt=Await(value=Call(func=Name(id='f', ctx=Load()), args=[Name(id='x', ctx=Load())])), generators=[comprehension(target=Name(id='x', ctx=Store()), iter=Name(id='xs', ctx=Load()), ifs=[Await(value=Call(func=Name(id='g', ctx=Load()), args=[Name(id='x', ctx=Load())]))], is_async=1)])
asynchronous comprehension outside of an asynchronous function
GeneratorExp(elt=Name(id='x', ctx=Load()), generators=[comprehension(target=Name(id='x', ctx=Store()), iter=Name(id='xs', ctx=Load()), is_async=1), comprehension(target=Name(id='y', ctx=Store()), iter=Name(id='x', ctx=Load()), is_async=0)])
DictComp(key=Name(id='a', ctx=Load()), value=Name(id='b', ctx=Load()), generators=[comprehension(target=Tuple(elts=[Name(id='a', ctx=Store()), Name(id='b', ctx=Store())], ctx=Store()), iter=Name(id='t', ctx=Load()), is_async=1)])
asynchronous comprehension outside of an asynchronous function
SetComp(elt=Name(id='y', ctx=Load()), generators=[comprehension(target=Name(id='x', ctx=Store()), iter=Name(id='t', ctx=Load()), is_async=0), comprehension(target=Name(id='y', ctx=Store()), iter=Name(id='x', ctx=Load()), is_async=1)])
asynchronous comprehension outside of an asynchronous function
`,
    );
  });
  it("requires parentheses when a generator shares an argument list", async () => {
    await check(
      String.raw`for text in ['f(x for x in y, 1)', 'f(1, x for x in y)', 'f(x for x in y,)', 'f(x for x in y if x, z=2)', 'f((x for x in y), 1)']:
    try:
        compile(text, 'test.py', 'eval')
        print('ok')
    except SyntaxError as e:
        print(e.msg, e.offset, e.end_offset)
`,
      `Generator expression must be parenthesized 3 15
Generator expression must be parenthesized 6 18
Generator expression must be parenthesized 3 15
Generator expression must be parenthesized 3 20
ok
`,
    );
  });
  it("checks await in the enclosing scope only for the first iterable", async () => {
    await check(
      String.raw`for text in ['await f(x)', '[await f(x) for x in xs]', '[x for x in xs if await g(x)]', '(await f(x) for x in xs)', '[await f(x) async for x in xs]', '((await x) for x in xs)', '(x for x in await xs)', 'def f(): return await x', 'def f(): return [await x for x in xs]', 'lambda: await g()', 'def f(): return [x async for x in y]']:
    try:
        compile(text, 'test.py', 'exec')
        print('ok')
    except SyntaxError as e:
        print(e.msg, e.offset, e.end_offset)
`,
      `'await' outside function 1 11
asynchronous comprehension outside of an asynchronous function 1 25
asynchronous comprehension outside of an asynchronous function 1 30
ok
asynchronous comprehension outside of an asynchronous function 1 31
ok
'await' outside function 13 21
'await' outside async function 17 24
asynchronous comprehension outside of an asynchronous function 17 38
'await' outside async function 9 18
asynchronous comprehension outside of an asynchronous function 17 37
`,
    );
  });
  it("reports CPython ranges for invalid asynchronous expressions", async () => {
    await check(
      String.raw`for text in ['await x','[await g(x) for x in t]', '[x async for x in t]', 'def f(): return await g(x)', 'x = (x for x in await y)']:
    try: compile(text, 'test.py', 'exec')
    except SyntaxError as e: print(e.args, e.text, e.lineno, e.offset, e.end_offset)
`,
      `("'await' outside function",) None 1 1 8
('asynchronous comprehension outside of an asynchronous function',) None 1 1 24
('asynchronous comprehension outside of an asynchronous function',) None 1 1 21
("'await' outside async function",) None 1 17 27
("'await' outside function",) None 1 17 24
`,
    );
  });
  it("distinguishes bare, keyword and positional generators", async () => {
    await check(
      String.raw`for text in ['def f(n):\n    return i*i for i in range(n)', 'dict(a = i for i in range(10))', 'f(x=1 + y for y in z)', 'x for x in z', 'z = x for x in y', 'f(x=1, y for y in z)', 'f((x) for x in xs,)', 'sum(x for x in xs if x > 0, 0)']:
    try:
        compile(text, 'test.py', 'exec')
        print('ok')
    except SyntaxError as e:
        print(e.msg, e.lineno, e.offset, e.end_offset)
`,
      `invalid syntax 2 16 19
invalid syntax. Maybe you meant '==' or ':=' instead of '='? 1 6 9
invalid syntax. Maybe you meant '==' or ':=' instead of '='? 1 3 5
invalid syntax 1 3 6
invalid syntax 1 7 10
Generator expression must be parenthesized 1 8 20
Generator expression must be parenthesized 1 4 18
Generator expression must be parenthesized 1 5 27
`,
    );
  });
  it("propagates formatted field scope checks and locates tuple elements", async () => {
    await check(
      String.raw`import ast
for text in ['f"{await f()}"', '[f"{await f()}" for i in xs]', '(f"{await f()}" for i in xs)', '[x for x in (await f())]']:
    try:
        compile(text, '<f>', 'eval')
        print('ok')
    except SyntaxError as e:
        print(e.msg)
print(ast.dump(ast.parse("[(x,y) for x in a for y in b]", mode="eval").body.elt, include_attributes=True))
`,
      `'await' outside function
asynchronous comprehension outside of an asynchronous function
ok
'await' outside function
Tuple(elts=[Name(id='x', ctx=Load(), lineno=1, col_offset=2, end_lineno=1, end_col_offset=3), Name(id='y', ctx=Load(), lineno=1, col_offset=4, end_lineno=1, end_col_offset=5)], ctx=Load(), lineno=1, col_offset=1, end_lineno=1, end_col_offset=6)
`,
    );
  });
  it("reports the first argument order violation after keyword and mapping arguments", async () => {
    await check(
      String.raw`for text in ["f(a=1, 2)", "f(**kwargs, 2)", "f(**d, a=1, 2)", "f(**d, *xs)", "f(a=1, *xs, 2)", "f(a=1, a=2)", "f(**d, x for x in xs)"]:
    try:
        compile(text, '<kw>', 'eval')
    except SyntaxError as e:
        print(e.msg, e.offset, e.end_offset)
`,
      `positional argument follows keyword argument 9 10
positional argument follows keyword argument unpacking 14 15
positional argument follows keyword argument unpacking 14 15
iterable argument unpacking follows keyword argument unpacking 6 11
positional argument follows keyword argument 14 15
keyword argument repeated: a 8 11
Generator expression must be parenthesized 8 21
`,
    );
  });
  it("checks repeated keywords when compiling and preserves syntax ranges", async () => {
    await check(
      String.raw`import ast
for text in ['f(a=1, x, y)', 'f(a=1, x + 3, y=4)', 'f(**d, a=1, *x)', 'f(**d ,  *x)', 'f(a=1, a=2)', 'f(**a, *[2])', 'f(x=1, 1, **d)']:
    for flags in (0, ast.PyCF_ONLY_AST):
        try:
            compile(text, '<kw>', 'eval', flags)
            print('ok')
        except SyntaxError as e:
            print(e.msg, e.offset, e.end_offset, e.text is None)
`,
      `positional argument follows keyword argument 12 13 False
positional argument follows keyword argument 12 13 False
positional argument follows keyword argument 18 19 False
positional argument follows keyword argument 18 19 False
iterable argument unpacking follows keyword argument unpacking 11 15 False
iterable argument unpacking follows keyword argument unpacking 11 15 False
iterable argument unpacking follows keyword argument unpacking 7 12 False
iterable argument unpacking follows keyword argument unpacking 7 12 False
keyword argument repeated: a 8 11 True
ok
iterable argument unpacking follows keyword argument unpacking 6 12 False
iterable argument unpacking follows keyword argument unpacking 6 12 False
positional argument follows keyword argument 14 15 False
positional argument follows keyword argument 14 15 False
`,
    );
  });
});
