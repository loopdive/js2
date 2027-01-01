// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython index conversion and repetition on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("tries numeric slots before sequence repetition and distinguishes direct calls", async () => {
    await check(
      `class Count:
    def __index__(self):
        return 2
class Reflected(Count):
    def __rmul__(self, seq):
        return "right"
    def __mul__(self, seq):
        return "left"
class Decline(Count):
    def __rmul__(self, seq):
        return NotImplemented
for x in ([4], (4,), 'ab', b'ab', bytearray(b'ab')):
    n = Reflected()
    print(x * n, n * x, x.__mul__(n), x.__rmul__(n))
    print(type(x).__mul__(x, Count()), x * Decline(), True * x)
for x in ([4], bytearray(b'ab')):
    a = x
    x *= Reflected()
    print(x, a)
    print(a.__imul__(Count()) is a, a)
    a *= Decline()
    print(a)
`,
      `right left [4, 4] [4, 4]
[4, 4] [4, 4] [4]
right left (4, 4) (4, 4)
(4, 4) (4, 4) (4,)
right left abab abab
abab abab ab
right left b'abab' b'abab'
b'abab' b'abab' b'ab'
right left bytearray(b'abab') bytearray(b'abab')
bytearray(b'abab') bytearray(b'abab') bytearray(b'ab')
right [4]
True [4, 4]
[4, 4, 4, 4]
right bytearray(b'ab')
True bytearray(b'abab')
bytearray(b'abababab')
`,
    );
  });
  it("reports invalid indices and wrapper arguments using guest exceptions", async () => {
    await check(
      `class Large:
    def __index__(self):
        return -2**100
class Wrong:
    def __index__(self):
        return "bad"
class Stops:
    def __index__(self):
        raise ValueError("stopped")
for x in ([], (), '', b'', bytearray()):
    for n in (None, Large(), Wrong(), Stops(), 2147483648):
        try:
            print(x.__mul__(n))
        except Exception as e:
            print(type(e).__name__, str(e))
    try:
        x * None
    except TypeError as e:
        print(str(e))
for f in (lambda: list.__mul__(), lambda: list.__mul__((), 1), lambda: [].__mul__(), lambda: [].__mul__(1,2), lambda: [].__mul__(n=1)):
    try:
        f()
    except TypeError as e:
        print(str(e))
`,
      `TypeError 'NoneType' object cannot be interpreted as an integer
OverflowError cannot fit 'Large' into an index-sized integer
TypeError __index__ returned non-int (type str)
ValueError stopped
OverflowError cannot fit 'int' into an index-sized integer
can't multiply sequence by non-int of type 'NoneType'
TypeError 'NoneType' object cannot be interpreted as an integer
OverflowError cannot fit 'Large' into an index-sized integer
TypeError __index__ returned non-int (type str)
ValueError stopped
OverflowError cannot fit 'int' into an index-sized integer
can't multiply sequence by non-int of type 'NoneType'
TypeError 'NoneType' object cannot be interpreted as an integer
OverflowError cannot fit 'Large' into an index-sized integer
TypeError __index__ returned non-int (type str)
ValueError stopped
OverflowError cannot fit 'int' into an index-sized integer
can't multiply sequence by non-int of type 'NoneType'
TypeError 'NoneType' object cannot be interpreted as an integer
OverflowError cannot fit 'Large' into an index-sized integer
TypeError __index__ returned non-int (type str)
ValueError stopped
OverflowError cannot fit 'int' into an index-sized integer
can't multiply sequence by non-int of type 'NoneType'
TypeError 'NoneType' object cannot be interpreted as an integer
OverflowError cannot fit 'Large' into an index-sized integer
TypeError __index__ returned non-int (type str)
ValueError stopped
OverflowError cannot fit 'int' into an index-sized integer
can't multiply sequence by non-int of type 'NoneType'
descriptor '__mul__' of 'list' object needs an argument
descriptor '__mul__' requires a 'list' object but received a 'tuple'
expected 1 argument, got 0
expected 1 argument, got 2
wrapper __mul__() takes no keyword arguments
`,
    );
  });
  it("reads the sequence after conversion, preserves aliases and warns on int subclass results", async () => {
    await check(
      `import operator, warnings
class Changed:
    def __index__(self):
        x.append(7)
        return 2
x = [1]
alias = x
x *= Changed()
print(alias is x, alias)
x *= -1
print(alias)
class Special(int):
    def __index__(self):
        raise AssertionError
class Count:
    def __index__(self):
        return Special(2)
with warnings.catch_warnings(record=True) as seen:
    warnings.simplefilter("always")
    print(operator.index(Special(3)), operator.index(True), operator.index(Count()))
    print(len(seen), seen[0].category.__name__, str(seen[0].message))
t = (1, 2)
print(t * 1 is t, 1 * t is t, () * 2147483647)
`,
      `True [1, 7, 1, 7]
[]
3 1 2
1 DeprecationWarning __index__ returned non-int (type Special).  The ability to return an instance of a strict subclass of int is deprecated, and may be removed in a future version of Python.
True True ()
`,
    );
  });
  it("uses the same mutation rules for item wrappers and raises on oversized counts", async () => {
    await check(
      `class Key:
    def __index__(self):
        return -2
for x in ([1, 2, 3], bytearray([1, 2, 3])):
    alias = x
    print(x.__setitem__(Key(), 8), alias)
    print(type(x).__delitem__(x, Key()), alias)
    print(type(x).__setitem__(x, slice(1,2), [4,5]), alias)
    print(x.__delitem__(slice(None,None,2)), alias)
d = {'a': 1}
print(dict.__setitem__(d, 'b', 2), d)
print(d.__delitem__('a'), d)
for f in (lambda: [].__setitem__(0), lambda: [].__delitem__(1,2), lambda: bytearray().__mul__(1.2)):
    try:
        f()
    except TypeError as e:
        print(str(e))
for x in ('abc', b'abc', [1, 2], (1, 2), bytearray([1])):
    try:
        print(x * -2147483649)
    except OverflowError as e:
        print(str(e))
`,
      `None [1, 8, 3]
None [1, 3]
None [1, 4, 5]
None [4]
None bytearray(b'\\x01\\x08\\x03')
None bytearray(b'\\x01\\x03')
None bytearray(b'\\x01\\x04\\x05')
None bytearray(b'\\x04')
None {'a': 1, 'b': 2}
None {'b': 2}
__setitem__ expected 2 arguments, got 1
expected 1 argument, got 2
'float' object cannot be interpreted as an integer
cannot fit 'int' into an index-sized integer
cannot fit 'int' into an index-sized integer
cannot fit 'int' into an index-sized integer
cannot fit 'int' into an index-sized integer
cannot fit 'int' into an index-sized integer
`,
    );
  });
});
