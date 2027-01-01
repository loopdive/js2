// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython builtin documentation on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("exposes class docs on builtin instances without leaking type signatures", async () => {
    await check(
      String.raw`for x in ('abc', b'a', 10, True, 2.5, [3], {}, (), {1}, range(3), slice(1), object()):
    print(type(x).__name__, len(x.__doc__), type(x).__doc__ == x.__doc__)
print(str.__doc__.splitlines()[0])
print(getattr('abc', '__text_signature__', 'missing'))
`,
      `str 404 True
bytes 458 True
int 604 True
bool 203 True
float 67 True
list 141 True
dict 370 True
tuple 233 True
set 49 True
range 420 True
slice 115 True
object 173 True
str(object='') -> str
missing
`,
    );
  });
  it("separates Argument Clinic signatures from type and function docs", async () => {
    await check(
      String.raw`for value in (bool, str, int, float, list, range, dict, type, object, zip, enumerate, len, abs, print):
    print(value.__name__, len(value.__doc__), value.__text_signature__)
`,
      `bool 203 (object=False, /)
str 404 None
int 604 None
float 67 (x=0, /)
list 141 (iterable=(), /)
range 420 None
dict 370 None
type 79 None
object 173 ()
zip 441 (*iterables, strict=False)
enumerate 310 (iterable, start=0)
len 42 ($module, obj, /)
abs 42 ($module, x, /)
print 312 ($module, /, *args, sep=' ', end='\\n', file=None, flush=False)
`,
    );
  });
  it("respects class masking and user definitions named like builtins", async () => {
    await check(
      String.raw`import builtins
original = str
class str:
    """local class"""
class Child(original):
    pass
class WithDoc(original):
    """local child"""
builtins.str = str
print(str.__doc__, str().__doc__, Child.__doc__, Child('hi').__doc__)
print(WithDoc('hi').__doc__, 'hi'.__doc__ == original.__doc__)
builtins.str = original
def len():
    """local function"""
print(len.__doc__)
`,
      `local class local class None None
local child True
local function
`,
    );
  });
  it("uses normal instance storage to override builtin exception docs", async () => {
    await check(
      String.raw`print(ValueError.__doc__, ValueError.__text_signature__)
exc = ValueError()
print(exc.__doc__)
exc.__doc__ = 'custom'
print(exc.__doc__, ValueError.__doc__)
`,
      `Inappropriate argument value (of correct type). None
Inappropriate argument value (of correct type).
custom Inappropriate argument value (of correct type).
`,
    );
  });
});
