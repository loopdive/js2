// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython template strings on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("preserves literal boundaries, source text and raw conversions", async () => {
    await check(
      `from string.templatelib import Template, Interpolation, convert
name = 'Café'
width = 9
x = t'Hi {name!a:>{width}}' t' {name = }'
print(type(x) is Template, x.strings, x.values)
for part in x:
    match part:
        case Interpolation(value, expr, conv, spec):
            print(expr, conv, spec, convert(value, conv))
        case str(): print(repr(part))
print(repr(rt'\\n{{{name}}}'))
`,
      "True ('Hi ', ' name = ', '') ('Café', 'Café')\n'Hi '\nname a >9 'Caf\\xe9'\n' name = '\nname r  'Café'\nTemplate(strings=('\\\\n{', '}'), interpolations=(Interpolation('Café', 'name', None, ''),))\n",
    );
  });
  it("keeps expression and format evaluation in source order without formatting the value", async () => {
    await check(
      `seen = []
def mark(x):
    seen.append(x)
    return x
class Value:
    def __repr__(self):
        raise AssertionError
v = Value()
x = t'{mark(3):>{mark(6)}}{v!r} {mark(7)}'
print(seen, x.strings, x.interpolations[0].format_spec)
print(x.values[1] is v, x.interpolations[1].conversion)
print(t"{'text'}", t"{  v is v  }")
`,
      "[3, 6, 7] ('', '', ' ', '') >6\nTrue r\nTemplate(strings=('', ''), interpolations=(Interpolation('text', \"'text'\", None, ''),)) Template(strings=('', ''), interpolations=(Interpolation(True, '  v is v', None, ''),))\n",
    );
  });
  it("coalesces strings, retains empty ends and exhausts iterators", async () => {
    await check(
      `from string.templatelib import Template,Interpolation
i = Interpolation(3, 'x')
t = Template(i, 'a', 'b', i) + t"{0}"
print(t, t.values, tuple(t))
it = iter(t'')
print(iter(it) is it, next(it, 'done'), next(it, 'still done'))
try: Template(42)
except TypeError as e: print(e)
try: Interpolation(0, 'x', 'w')
except ValueError as e: print(e)
`,
      "Template(strings=('', 'ab', '', ''), interpolations=(Interpolation(3, 'x', None, ''), Interpolation(3, 'x', None, ''), Interpolation(0, '0', None, ''))) (3, 3, 0) (Interpolation(3, 'x', None, ''), 'ab', Interpolation(3, 'x', None, ''), Interpolation(0, '0', None, ''))\nTrue done still done\nTemplate.__new__ *args need to be of type 'str' or 'Interpolation', got int\nInterpolation() argument 'conversion' must be one of 's', 'a' or 'r'\n",
    );
  });
  it("distinguishes malformed templates from runtime lookup errors", async () => {
    await check(
      `for text in ("t'{n!z}'", "t'{n}' 'x'", "t'{}'", "t'{x=y}'", "t'{n}'"):
    try: eval(text)
    except SyntaxError as e: print(e.msg)
    except NameError: print('lookup')
`,
      "t-string: invalid conversion character 'z': expected 's', 'r', or 'a'\ncannot mix t-string literals with string or bytes literals\nt-string: valid expression required before '}'\nt-string: expecting '!', or ':', or '}'\nlookup\n",
    );
  });
  it("uses CPython context manager aliases and the original template conversion helper", async () => {
    await check(
      `from types import GenericAlias
from contextlib import AbstractContextManager, AbstractAsyncContextManager
from string.templatelib import convert
for cls in (AbstractContextManager, AbstractAsyncContextManager):
    print(cls[int].__origin__ is cls, cls[int].__args__, isinstance(cls[int],GenericAlias))
try: convert('x','z')
except ValueError as e: print(e)
`,
      "True (<class 'int'>,) True\nTrue (<class 'int'>,) True\ninvalid conversion specifier: z\n",
    );
  });
  it("resumes a suspended interpolation without evaluating it twice", async () => {
    await check(
      `def make():
    yield t"before {(yield 1)!r} after"
g = make()
print(next(g))
print(g.send(42))
`,
      "1\nTemplate(strings=('before ', ' after'), interpolations=(Interpolation(42, '(yield 1)', 'r', ''),))\n",
    );
  });
});
