// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython 3.14.6 Lib/test/test_descr.py, test_weakref.py, test_annotationlib.py and test_ast/. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython introspection on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("combines special slots in either base order and freezes private slot names", async () => {
    await check(
      `class D:
    __slots__ = ["__dict__"]
class W:
    __slots__ = ["__weakref__"]
class Left(D, W): __slots__ = ()
class Right(W, D): __slots__ = []
for t in D, W, Left, Right:
    x = t()
    print(hasattr(x, "__dict__"), hasattr(x, "__weakref__"))
class _Owner:
    __slots__ = ["__x", "abc", "café"]
    def read(self): return self.__x
x = _Owner()
_Owner.__slots__.append("new")
x._Owner__x = 5
x.café = 2
print(x.read(), x.café, hasattr(x,"__x"))
try: x.new = 1
except AttributeError: print("fixed")
try:
    class Invalid(Left): __slots__ = "__weakref__"
except TypeError as e: print(e)
for op in (lambda w: setattr(w,"__weakref__",None), lambda w: delattr(w,"__weakref__")):
    try: op(W())
    except AttributeError as e: print(e)
`,
      "True False\nFalse True\nTrue True\nTrue True\n5 2 False\nfixed\n__weakref__ slot disallowed: we already got one\n" +
        "attribute '__weakref__' of 'W' objects is not writable\n".repeat(2),
    );
  });

  it("keeps a referent only through a live owner, including a captured cell", async () => {
    await check(
      `import weakref
class X: __slots__ = ("__weakref__",)
class Y: __slots__ = ()
x = X()
r = weakref.ref(x)
print(r is weakref.ref(x, None), x.__weakref__ is r, weakref.getweakrefs(x) == [r])
del r
print(x.__weakref__, weakref.getweakrefcount(x))
r = weakref.ref(x)
box = {"key": [x]}
del x
print(r() is box["key"][0])
del box
print(r(), weakref.ref(X())())
def make():
    y = X()
    def read(): return y
    return weakref.ref(y), read
r, f = make()
print(r() is f())
del f
print(r())
try: weakref.ref(Y())
except TypeError as e: print(e)
try: weakref.ref(X(), callback=None)
except TypeError as e: print(e)
`,
      "True True True\nNone 0\nTrue\nNone None\nTrue\nNone\ncannot create weak reference to 'Y' object\nref() takes no keyword arguments\n",
    );
  });

  it("refuses ambiguous cyclic lifetimes", () => {
    const create = "import weakref\nclass C: pass\nx = C()\n";
    expect(() => compile(create + "x.cycle=x\nr=weakref.ref(x)\ndel x\nr()")).toThrow(/weak reference lifetime/);
  });

  it("imports the original ForwardRef and reads the type annotation descriptor", async () => {
    await check(
      `from annotationlib import ForwardRef, Format, get_annotations
x = ForwardRef("Foo")
print(x.__forward_arg__, repr(x), x.evaluate(format=Format.STRING))
print(x == ForwardRef("Foo"), x == ForwardRef("Bar"))
try: isinstance(42,x)
except TypeError: print("type")
class A: pass
print(get_annotations(A))
A.__annotations__ = {"a": int}
print(get_annotations(A)["a"] is int)
class D(dict):
    def __missing__(self, key): return key + 2
print(D()[4])
`,
      "Foo ForwardRef('Foo') Foo\nTrue False\ntype\n{}\nTrue\n6\n",
    );
  });

  it("validates isinstance operands in order, including OrderedDict", async () => {
    await check(
      `from collections import OrderedDict
print(isinstance({},(OrderedDict,dict)),isinstance(OrderedDict(),OrderedDict))
print(isinstance(1,(int,42)))
try: isinstance("x",(int,42))
except TypeError: print("type")
`,
      "True True\nTrue\ntype\n",
    );
  });

  it("uses the ASDL field types and the original AST transformer and dump", async () => {
    await check(
      `import ast
class Change(ast.NodeTransformer):
    def visit_Name(self,node):
        return ast.Name(id=node.id.upper())
print(ast.dump(Change().visit(ast.parse("a+b", mode="eval"))))
m=ast.parse("def f(x: int = 0, *, y): ...")
a = m.body[0].args
print(a.args[0].annotation.id, a.kwonlyargs[0].arg, a.kw_defaults, a.defaults[0].value)
print(ast.Module._field_types["body"].__origin__ is list, ast.Add.__match_args__)
first=ast.Call(func=ast.Name(id="x"))
first.args.append(ast.Constant(42))
print(ast.Call(func=ast.Name(id="y")).args)
`,
      "Expression(body=BinOp(left=Name(id='A', ctx=Load()), op=Add(), right=Name(id='B', ctx=Load())))\nint y [None] 0\nTrue ()\n[]\n",
    );
  });

  it("preserves UTF-8 byte offsets and never calls source inside literal_eval", async () => {
    await check(
      `import ast
x = ast.parse("f('é', b)", mode="eval").body
print(x.end_col_offset, x.args[0].end_col_offset, x.args[1].col_offset)
print(ast.literal_eval(ast.parse("-3+6j", mode="eval")))
try: ast.literal_eval("print(123)")
except ValueError: print("refused")
try: ast.literal_eval("\\n -1")
except IndentationError: print("indent")
`,
      "10 6 8\n(-3+6j)\nrefused\nindent\n",
    );
  });
});
